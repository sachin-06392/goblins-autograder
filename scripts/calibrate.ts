/**
 * Measure the real grader, so the mock grader can imitate it.
 *
 * This is the hinge of the whole cost argument. We spend a few cents, once, on a
 * small sample of real model calls; we record the latency distribution and
 * failure mix; and from then on the load test replays that distribution for free
 * as often as we like. Re-run it when the model, the prompt, or the image size
 * changes -- those are the three things that move the numbers.
 *
 *   GRADER_MODE=real npx tsx scripts/calibrate.ts --samples 20
 *
 * Writes db/latency-profile.json, which lib/grader/mock.ts picks up automatically.
 */
import fs from "node:fs";
import path from "node:path";
import { RealGrader } from "../lib/grader/real";
import { fallbackRubric } from "../lib/assignments";
import { DEFAULT_PROFILE, type LatencyProfile } from "../lib/grader/mock";

// One real piece of work: an actual export from this app's whiteboard, showing a
// correct solution ("3 x 12 = 36, 36 - 19 = 17"). Calibrating with a real image
// matters because a vision model's latency follows the picture's pixel
// dimensions, not its file size -- a tiny placeholder would flatter the pipeline.
const PROBLEM =
  "A baker has 3 trays with 12 buns on each. She sells 19 buns. How many are left? Show your working.";
const ANSWER_KEY = "3 x 12 = 36; 36 - 19 = 17 buns";
const SAMPLE = path.join(process.cwd(), "scripts", "fixtures", "whiteboard-sample.png");

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : Number(process.argv[i + 1]) || fallback;
}

async function main() {
  const samples = Math.max(5, Math.min(100, arg("samples", 20)));

  if (process.env.GRADER_MODE !== "real") {
    console.error("refusing to calibrate against the mock grader. Set GRADER_MODE=real.");
    process.exit(2);
  }
  if (!process.env.AI_GATEWAY_API_KEY) {
    console.error("AI_GATEWAY_API_KEY is not set.");
    process.exit(2);
  }

  const grader = new RealGrader();
  const rubric = fallbackRubric();
  const png = fs.readFileSync(SAMPLE);
  const image = `data:image/png;base64,${png.toString("base64")}`;
  const maxScore = rubric.reduce((s, c) => s + c.points, 0);

  console.log(`calibrating: ${samples} real calls, ${Math.round(png.length / 1024)}KB whiteboard image each`);
  console.log(`model: ${process.env.GRADE_MODEL ?? "openai/gpt-4o-mini"}\n`);

  const latencies: number[] = [];
  const scores: number[] = [];
  let transient = 0;
  let timeouts = 0;
  let malformed = 0;

  for (let i = 0; i < samples; i++) {
    const t0 = Date.now();
    try {
      const r = await grader.grade({ prompt: PROBLEM, rubric, imageDataUrl: image, answerKey: ANSWER_KEY, workText: null });
      const ms = Date.now() - t0;
      latencies.push(ms);
      scores.push(r.score);
      process.stdout.write(`  ${String(i + 1).padStart(3)}  ${String(ms).padStart(6)}ms  ok   scored ${r.score}/${r.maxScore}\n`);
    } catch (err: any) {
      const ms = Date.now() - t0;
      const name = err?.name ?? "Error";
      const msg = String(err?.message ?? err);
      if (/timeout|abort/i.test(msg)) timeouts++;
      else if (/parse|JSON/i.test(msg)) malformed++;
      else transient++;
      process.stdout.write(`  ${String(i + 1).padStart(3)}  ${String(ms).padStart(6)}ms  ${name}: ${msg.slice(0, 90)}\n`);
      // A permanent error (bad key, unknown model, budget spent) will not get
      // better on call 2 -- stop rather than burn through the sample.
      if (name === "PermanentGraderError") {
        console.error("\nstopping: this error will not fix itself. Check the key, the model id, and the gateway budget.");
        process.exit(1);
      }
    }
    // Space the calls out so we measure steady-state latency rather than our own
    // burst hitting a rate limit -- the mock's failure rates cover that case.
    await new Promise((r) => setTimeout(r, 400));
  }

  if (latencies.length < 3) {
    console.error("\nnot enough successful calls to build a profile.");
    process.exit(1);
  }

  const sorted = [...latencies].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
  const percentiles = Array.from({ length: 11 }, (_, i) => at(i / 10));

  const total = samples;
  // Latency is replayed as measured. Failure rates are not allowed below the
  // default: twenty spaced-out calls that happen to see no 429s say little about
  // a spike, and a mock that never fails would let every load test pass with the
  // retry path unexercised (DECISIONS.md §4). The raw counts are kept alongside.
  const floored = (n: number, floor: number) => +Math.max(n / total, floor).toFixed(4);
  const profile: LatencyProfile = {
    label: `${process.env.GRADE_MODEL ?? "openai/gpt-4o-mini"}@whiteboard-sample`,
    measuredAt: new Date().toISOString(),
    samples: total,
    percentiles,
    transientFailureRate: floored(transient, DEFAULT_PROFILE.transientFailureRate),
    timeoutRate: floored(timeouts, DEFAULT_PROFILE.timeoutRate),
    malformedRate: floored(malformed, DEFAULT_PROFILE.malformedRate),
    observed: { calls: total, transient, timeouts, malformed },
  };

  const out = path.join(process.cwd(), "db", "latency-profile.json");
  fs.writeFileSync(out, JSON.stringify(profile, null, 2));

  console.log(`\n  p50 ${percentiles[5]}ms · p90 ${percentiles[9]}ms · max ${percentiles[10]}ms`);
  console.log(`  transient ${transient}/${total} · timeouts ${timeouts}/${total} · malformed ${malformed}/${total}`);
  console.log(`  replayed failure rates (floored at the defaults): transient ${profile.transientFailureRate} · timeout ${profile.timeoutRate} · malformed ${profile.malformedRate}`);
  // Not an accuracy measurement -- one answer, graded repeatedly -- but a useful
  // smoke signal: this work is fully correct, so a model that scores it low, or
  // scores it differently every time, is telling you something before any load
  // test does.
  const lo = Math.min(...scores);
  const hi = Math.max(...scores);
  console.log(`  this correct answer was scored between ${lo} and ${hi} out of ${maxScore} across ${scores.length} calls`);
  if (hi - lo > maxScore * 0.2) console.log(`  ! scores vary by more than 20% on identical work — grading is not stable on this model`);
  if (hi < maxScore * 0.7) console.log(`  ! a fully correct answer never scored above 70% — check the prompt or try another model`);
  console.log(`\n  written to ${path.relative(process.cwd(), out)}`);
  console.log(`  the mock grader will now replay these numbers. Load tests are free from here.\n`);
  process.exit(0);
}

main().catch((err) => {
  console.error("calibration failed:", err);
  process.exit(1);
});

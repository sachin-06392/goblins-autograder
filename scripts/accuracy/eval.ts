/**
 * Grade the accuracy set with the real grader and score the grader.
 *
 *   npx tsx scripts/accuracy/eval.ts --model openai/gpt-4.1-mini --prompt v1 --split dev
 *   npx tsx scripts/accuracy/eval.ts --model a,b,c --split dev            # compare models
 *   npx tsx scripts/accuracy/eval.ts --split test --repeat 2              # held-out, with consistency
 *
 * Needs AI_GATEWAY_API_KEY. Spends real money: every call's cost, as the gateway
 * reports it, is added to results/ledger.json, and the run refuses to start a
 * call that would take the ledger past --cap (default $18: the key holds $20, and the live app needs the rest).
 *
 * What "accurate" means here: a grade is correct when its total lands inside the
 * range a teacher would accept for that answer (see dataset.mjs). Also reported:
 * mean absolute error against the expected score, mean *signed* error (positive =
 * too lenient, negative = too harsh), large misses (2+ points outside the range),
 * and, with --repeat, how often identical work gets a different total.
 */
import fs from "node:fs";
import path from "node:path";
import { RealGrader } from "../../lib/grader/real";
import { PROMPTS } from "./prompts";
// @ts-ignore -- plain ESM data module
import { items as allItems } from "./dataset.mjs";

const here = path.join(process.cwd(), "scripts", "accuracy");
const resultsDir = path.join(here, "results");
fs.mkdirSync(resultsDir, { recursive: true });
const ledgerPath = path.join(resultsDir, "ledger.json");

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}
const models = (arg("model", process.env.GRADE_MODEL ?? "openai/gpt-4o-mini") as string).split(",");
const promptName = arg("prompt", "v0") as string;
const split = arg("split", "dev") as string;
const repeat = Number(arg("repeat", "1"));
const concurrency = Number(arg("concurrency", "6"));
const cap = Number(arg("cap", "18"));
const only = arg("only"); // comma-separated item ids or kinds, for spot checks
const label = arg("label");

if (!PROMPTS[promptName]) {
  console.error(`unknown --prompt ${promptName}; have: ${Object.keys(PROMPTS).join(", ")}`);
  process.exit(2);
}
if (!process.env.AI_GATEWAY_API_KEY) {
  console.error("AI_GATEWAY_API_KEY is not set.");
  process.exit(2);
}

type Ledger = { totalUsd: number; calls: number; runs: Array<{ label: string; usd: number; calls: number; at: string }> };
const ledger: Ledger = fs.existsSync(ledgerPath)
  ? JSON.parse(fs.readFileSync(ledgerPath, "utf8"))
  : { totalUsd: 0, calls: 0, runs: [] };
const saveLedger = () => fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));

const images = path.join(here, "images");
const items = (allItems() as any[]).filter(
  (it) =>
    // "all" means everything used for tuning (dev + test). The fresh split is
    // only ever graded by naming it: it is the final, held-out score.
    (split === "all" ? it.split !== "fresh" : it.split === split) &&
    (!only || only.split(",").some((o) => o === it.id || o === it.kind)),
);

const quantile = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r2 = (x: number | null) => (x === null ? null : Math.round(x * 100) / 100);

async function runModel(model: string) {
  const grader = new RealGrader({
    gradeModel: model,
    gradeSystem: PROMPTS[promptName],
    maxTokens: 2500,
    transcribe: promptName !== "v0",
    answerCheck: promptName === "v3",
  });
  const runLabel = label ?? `${split}-${model.replace(/\//g, "_")}-${promptName}${repeat > 1 ? `-x${repeat}` : ""}`;
  let spent = 0;
  let calls = 0;
  let stoppedForBudget = false;

  const jobs: Array<{ it: any; rep: number }> = [];
  for (let rep = 0; rep < repeat; rep++) for (const it of items) jobs.push({ it, rep });
  const out: any[] = [];

  let next = 0;
  async function worker() {
    while (next < jobs.length && !stoppedForBudget) {
      const { it, rep } = jobs[next++];
      // Refuse to start a call that could take the ledger past the cap. A grade
      // has never cost more than ~1 cent in measurement; 2 cents is the margin.
      if (ledger.totalUsd + 0.02 > cap) {
        stoppedForBudget = true;
        break;
      }
      const image = `data:image/png;base64,${fs.readFileSync(path.join(images, `${it.id}.png`)).toString("base64")}`;
      const req = { prompt: it.prompt, answerKey: it.answerKey, rubric: it.rubric, imageDataUrl: image, workText: null };
      let result: any = null;
      let error: string | null = null;
      const t0 = Date.now();
      for (let attempt = 0; attempt < 3 && !result; attempt++) {
        try {
          result = await grader.grade(req);
        } catch (e: any) {
          error = `${e?.name}: ${String(e?.message ?? e).slice(0, 200)}`;
          if (e?.name === "PermanentGraderError") break;
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
      const ms = Date.now() - t0;
      const cost = result?.costUsd ?? 0;
      spent += cost;
      calls++;
      ledger.totalUsd += cost;
      ledger.calls++;
      if (calls % 20 === 0) saveLedger();
      const score = result ? result.score : null;
      out.push({
        id: it.id,
        kind: it.kind,
        problem: it.problem,
        rep,
        range: it.range,
        expected: it.expected,
        score,
        inRange: score !== null && score >= it.range[0] && score <= it.range[1],
        criteria: result?.criteria ?? null,
        summary: result?.summary ?? null,
        transcription: result?.transcription ?? null,
        answerCheck: result?.answerCheck ?? null,
        ms,
        costUsd: cost,
        error: result ? null : error,
      });
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  ledger.runs.push({ label: runLabel, usd: +spent.toFixed(5), calls, at: new Date().toISOString() });
  saveLedger();

  // ------------------------------------------------------------ scoring
  const graded = out.filter((r) => r.score !== null);
  const dist = (r: any) => (r.score < r.range[0] ? r.range[0] - r.score : r.score > r.range[1] ? r.score - r.range[1] : 0);
  const byKind: Record<string, any> = {};
  for (const kind of [...new Set(items.map((i) => i.kind))]) {
    const rs = graded.filter((r) => r.kind === kind);
    byKind[kind] = {
      n: rs.length,
      inRange: r2(rs.filter((r) => r.inRange).length / Math.max(1, rs.length)),
      meanSigned: r2(mean(rs.map((r) => r.score - r.expected))),
      meanScore: r2(mean(rs.map((r) => r.score))),
      range: rs[0]?.range,
    };
  }
  let consistency: any = null;
  if (repeat > 1) {
    const groups = new Map<string, number[]>();
    for (const r of graded) groups.set(r.id, [...(groups.get(r.id) ?? []), r.score]);
    const multi = [...groups.values()].filter((g) => g.length > 1);
    consistency = {
      items: multi.length,
      identical: r2(multi.filter((g) => Math.max(...g) === Math.min(...g)).length / Math.max(1, multi.length)),
      meanSpread: r2(mean(multi.map((g) => Math.max(...g) - Math.min(...g)))),
      maxSpread: multi.length ? Math.max(...multi.map((g) => Math.max(...g) - Math.min(...g))) : null,
    };
  }
  const summary = {
    label: runLabel,
    model,
    prompt: promptName,
    split,
    repeat,
    at: new Date().toISOString(),
    items: items.length,
    grades: out.length,
    failed: out.length - graded.length,
    stoppedForBudget,
    inRange: r2(graded.filter((r) => r.inRange).length / Math.max(1, graded.length)),
    mae: r2(mean(graded.map((r) => Math.abs(r.score - r.expected)))),
    meanSigned: r2(mean(graded.map((r) => r.score - r.expected))),
    meanOutside: r2(mean(graded.map(dist))),
    bigMisses: graded.filter((r) => dist(r) >= 2).length,
    costUsd: +spent.toFixed(4),
    costPerGrade: +(spent / Math.max(1, calls)).toFixed(6),
    latencyMs: { p50: quantile(out.map((r) => r.ms), 0.5), p95: quantile(out.map((r) => r.ms), 0.95) },
    consistency,
    byKind,
  };
  fs.writeFileSync(path.join(resultsDir, `${runLabel}.json`), JSON.stringify({ summary, results: out }, null, 2));

  console.log(`\n== ${model} · prompt ${promptName} · ${split} (${items.length} items${repeat > 1 ? ` x${repeat}` : ""})`);
  console.log(
    `   in range ${Math.round((summary.inRange ?? 0) * 100)}%  · MAE ${summary.mae}  · signed ${summary.meanSigned}  · big misses ${summary.bigMisses}` +
      `  · failed ${summary.failed}  · $${summary.costUsd} ($${summary.costPerGrade}/grade)  · p50 ${summary.latencyMs.p50}ms p95 ${summary.latencyMs.p95}ms` +
      (consistency ? `  · identical on repeat ${Math.round(consistency.identical * 100)}% (max spread ${consistency.maxSpread})` : ""),
  );
  for (const [k, v] of Object.entries(byKind)) {
    console.log(`     ${k.padEnd(12)} in-range ${String(Math.round((v.inRange ?? 0) * 100)).padStart(3)}%  mean ${String(v.meanScore).padStart(5)}  want ${v.range?.[0]}-${v.range?.[1]}  signed ${v.meanSigned}`);
  }
  if (stoppedForBudget) console.log(`   !! stopped: ledger would pass the $${cap} cap`);
  return summary;
}

async function main() {
  console.log(`ledger before: $${ledger.totalUsd.toFixed(4)} over ${ledger.calls} calls (cap $${cap})`);
  for (const m of models) await runModel(m);
  console.log(`\nledger after: $${ledger.totalUsd.toFixed(4)} over ${ledger.calls} calls`);
}
main().catch((e) => {
  saveLedger();
  console.error(e);
  process.exit(1);
});

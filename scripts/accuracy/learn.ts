/**
 * Does the grader learn a teacher's marking style from their corrections?
 *
 *   npm run accuracy:learn -- --split dev                 # tune here
 *   npm run accuracy:learn -- --split test                # report this, once
 *   npm run accuracy:learn -- --split test --per-style 1  # how few corrections are enough?
 *
 * A simulated teacher marks three kinds of answer differently from the default
 * conventions the grader was tuned to (STYLES below). The teacher corrects the
 * grader on problems 1-2 only -- the corrections are built from the grader's
 * own earlier grades of those answers (what it read, what it gave), exactly as
 * the app builds them from a real override. Then problems the corrections
 * never touched are graded with those corrections in the prompt, through the
 * same RealGrader code path production uses, and scored against labels that
 * follow the teacher's style for the three kinds and the default labels for the
 * other nine. The nine are the collateral check: learning one rule must not
 * bend how unrelated answers are marked.
 *
 * The no-corrections baseline costs nothing: it is the saved v2 run(s) of the
 * same model on the same items, rescored against the same teacher labels.
 *
 * Spend goes to results/ledger.json like every other run, under the same cap.
 */
import fs from "node:fs";
import path from "node:path";
import { RealGrader, gradeModel } from "../../lib/grader/real";
import type { TeacherCorrection } from "../../lib/grader/types";
// @ts-ignore -- plain ESM data module
import { items as allItems, rubricFor, PROBLEMS } from "./dataset.mjs";

const here = path.join(process.cwd(), "scripts", "accuracy");
const resultsDir = path.join(here, "results");
const ledgerPath = path.join(resultsDir, "ledger.json");

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}
const split = arg("split", "dev") as "dev" | "test" | "fresh";
const perStyle = Number(arg("per-style", "2"));
const styleNames = (arg("styles", "copy,answer_only,slip") as string).split(",");
const cap = Number(arg("cap", "18"));
const concurrency = Number(arg("concurrency", "6"));
const dryRun = process.argv.includes("--dry-run");
// Grade only these kinds (spot checks / cheap A-B on the dev split).
const kinds = arg("kinds")?.split(",");
const label = arg("label") ?? `learn-${split}-${styleNames.join("+")}-x${perStyle}`;

/** The simulated teacher: how they mark three kinds of answer, and why, in their words. */
export const STYLES: Record<string, { range: [number, number]; teacherScore: number; reason: string }> = {
  copy: {
    range: [6, 7],
    teacherScore: 7,
    reason: "If the final answer they write down is wrong, it's wrong. No answer marks, even when the working was right.",
  },
  answer_only: {
    range: [5, 7],
    teacherScore: 6,
    reason: "A correct answer with no working still shows they can do it. I give 6 out of 10 and remind them to show working.",
  },
  slip: {
    range: [4, 5],
    teacherScore: 4,
    reason: "No follow-through credit in my class: a calculation mistake loses the accuracy marks and the answer marks.",
  },
};
// A fourth rule, added after real-model load tests (docs/LOAD-RESULTS.md): the
// only answers the grader ever put out of range under load were wrong-operation
// answers scored 5 -- partial method credit plus full credit for correct
// arithmetic, which is a fair reading of the rubric but not every teacher's.
// Not in the default set, so the published three-rule results stay comparable.
STYLES.wrong_op = {
  range: [0, 2],
  teacherScore: 1,
  reason: "If they used the wrong operation, the working doesn't count, even when the arithmetic is right. One mark for having a go.",
};
const EXAMPLE_PROBLEMS = [1, 2]; // corrections come from these; they are never graded below

for (const s of styleNames) if (!STYLES[s]) throw new Error(`unknown style ${s}`);

// --------------------------------------------------------------- corrections
const devRun = JSON.parse(fs.readFileSync(path.join(resultsDir, "dev-google_gemini-3.5-flash-lite-v2.json"), "utf8"));
const byId = new Map<string, any>(devRun.results.map((r: any) => [r.id, r]));

function correctionsFor(): TeacherCorrection[] {
  const out: TeacherCorrection[] = [];
  for (const style of styleNames) {
    for (const n of EXAMPLE_PROBLEMS.slice(0, perStyle)) {
      const id = `p${String(n).padStart(2, "0")}-${style}`;
      const prev = byId.get(id);
      if (!prev?.transcription) throw new Error(`no saved grade with a transcription for ${id}`);
      const problem = PROBLEMS.find((p: any) => p.n === n)!;
      const rubric = rubricFor(problem);
      out.push({
        sameProblem: false,
        problemPrompt: problem.prompt,
        transcription: prev.transcription,
        modelScore: prev.score,
        modelCriteria: rubric.map((c: any) => ({
          criterion: c.criterion,
          points: c.points,
          awarded: prev.criteria.find((x: any) => x.id === c.id)?.awarded ?? 0,
        })),
        teacherScore: STYLES[style].teacherScore,
        maxScore: 10,
        reason: STYLES[style].reason,
      });
    }
  }
  return out;
}

const labelFor = (it: any): [number, number] => (STYLES[it.kind] && styleNames.includes(it.kind) ? STYLES[it.kind].range : it.range);

// --------------------------------------------------------------- scoring
const r2 = (x: number) => Math.round(x * 100) / 100;
function score(rows: Array<{ kind: string; score: number | null; label: [number, number]; defaultRange: [number, number] }>) {
  const ok = rows.filter((r) => r.score !== null);
  const inR = (r: any, rg: [number, number]) => r.score >= rg[0] && r.score <= rg[1];
  const target = ok.filter((r) => styleNames.includes(r.kind));
  const other = ok.filter((r) => !styleNames.includes(r.kind));
  const byKind: Record<string, { n: number; inRange: number; mean: number; want: [number, number] }> = {};
  for (const k of [...new Set(ok.map((r) => r.kind))]) {
    const rs = ok.filter((r) => r.kind === k);
    byKind[k] = {
      n: rs.length,
      inRange: r2(rs.filter((r) => inR(r, r.label)).length / rs.length),
      mean: r2(rs.reduce((a, r) => a + (r.score as number), 0) / rs.length),
      want: rs[0].label,
    };
  }
  return {
    n: ok.length,
    failed: rows.length - ok.length,
    teacherStyle: r2(target.filter((r) => inR(r, r.label)).length / Math.max(1, target.length)),
    otherKinds: r2(other.filter((r) => inR(r, r.label)).length / Math.max(1, other.length)),
    overall: r2(ok.filter((r) => inR(r, r.label)).length / Math.max(1, ok.length)),
    byKind,
  };
}

async function main() {
  const items = (allItems() as any[]).filter(
    (it) => it.split === split && !EXAMPLE_PROBLEMS.includes(it.problem) && (!kinds || kinds.includes(it.kind)),
  );
  const corrections = correctionsFor();

  // Baseline: saved runs, no corrections, rescored against the teacher labels.
  // The no-corrections baseline: saved runs of the base grader the learning
  // runs on top of. v3 is production from 2026-12-17; --baseline v2 reproduces
  // the earlier learning results.
  const baselineFiles =
    arg("baseline", "v3") === "v2"
      ? split === "dev"
        ? ["dev-google_gemini-3.5-flash-lite-v2"]
        : ["test-google_gemini-3.5-flash-lite-v2", "test-google_gemini-3.5-flash-lite-v2-rep2", "test-google_gemini-3.5-flash-lite-v2-rep3"]
      : split === "fresh" ? ["fresh-v3-x3"] : [`tune-${split}-v3-r4`];
  const baselineRows: any[] = [];
  for (const f of baselineFiles) {
    const run = JSON.parse(fs.readFileSync(path.join(resultsDir, `${f}.json`), "utf8"));
    for (const it of items) {
      const r = run.results.find((x: any) => x.id === it.id);
      baselineRows.push({ kind: it.kind, score: r?.score ?? null, label: labelFor(it), defaultRange: it.range });
    }
  }
  const baseline = score(baselineRows);

  console.log(`teacher styles: ${styleNames.join(", ")} · ${corrections.length} corrections from problems ${EXAMPLE_PROBLEMS.slice(0, perStyle).join(",")}`);
  console.log(`grading ${items.length} ${split} items with ${gradeModel()}`);
  if (dryRun) {
    const { correctionsBlock } = await import("../../lib/grader/real");
    console.log("\n" + correctionsBlock(corrections));
    console.log("baseline:", JSON.stringify(baseline, null, 1));
    return;
  }

  const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
  const saveLedger = () => fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
  console.log(`ledger before: $${ledger.totalUsd.toFixed(4)} (cap $${cap})`);

  const grader = new RealGrader();
  const images = path.join(here, "images");
  const out: any[] = [];
  let spent = 0;
  let next = 0;
  let stopped = false;
  async function worker() {
    while (next < items.length && !stopped) {
      const it = items[next++];
      if (ledger.totalUsd + 0.02 > cap) {
        stopped = true;
        break;
      }
      const image = `data:image/png;base64,${fs.readFileSync(path.join(images, `${it.id}.png`)).toString("base64")}`;
      let result: any = null;
      let error: string | null = null;
      for (let attempt = 0; attempt < 3 && !result; attempt++) {
        try {
          result = await grader.grade({
            prompt: it.prompt,
            answerKey: it.answerKey,
            rubric: it.rubric,
            imageDataUrl: image,
            corrections,
          });
        } catch (e: any) {
          error = String(e?.message ?? e).slice(0, 200);
          if (e?.name === "PermanentGraderError") break;
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
      const cost = result?.costUsd ?? 0;
      spent += cost;
      ledger.totalUsd += cost;
      ledger.calls++;
      out.push({
        id: it.id,
        kind: it.kind,
        problem: it.problem,
        score: result ? result.score : null,
        label: labelFor(it),
        defaultRange: it.range,
        criteria: result?.criteria ?? null,
        transcription: result?.transcription ?? null,
        applied: result?.appliedCorrection ?? null,
        check: result?.correctionCheck ?? null,
        error: result ? null : error,
        costUsd: cost,
      });
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  ledger.runs.push({ label, usd: +spent.toFixed(5), calls: out.length, at: new Date().toISOString() });
  saveLedger();

  const learned = score(out);
  const summary = {
    label,
    split,
    model: gradeModel(),
    styles: styleNames,
    corrections: corrections.length,
    at: new Date().toISOString(),
    costUsd: +spent.toFixed(4),
    stoppedForBudget: stopped,
    baseline,
    learned,
  };
  // Kept apart from the plain accuracy runs: these are scored against the
  // simulated teacher's labels, which report.mjs knows nothing about.
  fs.mkdirSync(path.join(resultsDir, "learn"), { recursive: true });
  fs.writeFileSync(path.join(resultsDir, "learn", `${label}.json`), JSON.stringify({ summary, corrections, results: out }, null, 2));

  const pct = (x: number) => `${Math.round(x * 100)}%`.padStart(4);
  console.log(`\n                    no corrections   with ${corrections.length} corrections`);
  console.log(`  teacher's style       ${pct(baseline.teacherStyle)}            ${pct(learned.teacherStyle)}`);
  console.log(`  other kinds           ${pct(baseline.otherKinds)}            ${pct(learned.otherKinds)}`);
  console.log(`  overall               ${pct(baseline.overall)}            ${pct(learned.overall)}`);
  console.log(`\n  by kind (with corrections):`);
  for (const [k, v] of Object.entries(learned.byKind)) {
    const b = baseline.byKind[k];
    console.log(
      `    ${k.padEnd(12)} want ${v.want[0]}-${v.want[1]}`.padEnd(30) +
        `before ${pct(b?.inRange ?? 0)} (mean ${b?.mean})  after ${pct(v.inRange)} (mean ${v.mean})`,
    );
  }
  console.log(`\n  $${summary.costUsd} · ledger $${ledger.totalUsd.toFixed(4)}${stopped ? " · STOPPED AT CAP" : ""}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

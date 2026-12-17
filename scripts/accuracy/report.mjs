/**
 * Re-score every saved run against the *current* labels in dataset.mjs and print
 * a markdown table, so docs/ACCURACY.md is generated from raw results rather than
 * copied by hand (and so runs made before a label revision stay comparable).
 *
 *   node scripts/accuracy/report.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { items } from "./dataset.mjs";

const dir = path.join(process.cwd(), "scripts", "accuracy", "results");
const labels = new Map(items().map((i) => [i.id, i]));
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "ledger.json").sort();

const rows = [];
for (const f of files) {
  const { summary, results } = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const graded = results.filter((r) => r.score !== null);
  const scored = graded.map((r) => {
    const { range, expected } = labels.get(r.id);
    const dist = r.score < range[0] ? range[0] - r.score : r.score > range[1] ? r.score - range[1] : 0;
    return { ...r, range, expected, dist };
  });
  const n = scored.length;
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const blankish = scored.filter((r) => r.kind === "blank" || r.kind === "idk");
  rows.push({
    file: f.replace(/\.json$/, ""),
    split: summary.split,
    model: summary.model,
    prompt: summary.prompt,
    grades: n,
    inRange: mean(scored.map((r) => (r.dist === 0 ? 1 : 0))),
    mae: mean(scored.map((r) => Math.abs(r.score - r.expected))),
    signed: mean(scored.map((r) => r.score - r.expected)),
    big: scored.filter((r) => r.dist >= 2).length,
    phantom: blankish.filter((r) => r.score > 0).length + "/" + blankish.length,
    cost: summary.costPerGrade,
    p50: summary.latencyMs?.p50,
  });
}
const pct = (x) => `${Math.round(x * 100)}%`;
console.log("| split | model | prompt | grades | in range | MAE | signed | big misses | blank/idk given marks | $/grade | p50 |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of rows.sort((a, b) => a.split.localeCompare(b.split) || b.inRange - a.inRange)) {
  console.log(
    `| ${r.split} | ${r.model} | ${r.prompt} | ${r.grades} | ${pct(r.inRange)} | ${r.mae.toFixed(2)} | ${r.signed >= 0 ? "+" : ""}${r.signed.toFixed(2)} | ${r.big} | ${r.phantom} | ${r.cost.toFixed(5)} | ${(r.p50 / 1000).toFixed(1)}s |`,
  );
}

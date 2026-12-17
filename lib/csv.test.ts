import test from "node:test";
import assert from "node:assert/strict";
import { csvCell, detailedCsv, exportFilename, gradebookCsv, toCsv } from "./csv";

test("cells are quoted when they need to be", () => {
  assert.equal(csvCell("Ava Chen"), "Ava Chen");
  assert.equal(csvCell('say "hi", ok'), '"say ""hi"", ok"');
  assert.equal(csvCell("two\nlines"), '"two\nlines"');
  assert.equal(csvCell(7.5), "7.5");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(NaN), "");
});

test("a student name cannot become a spreadsheet formula", () => {
  for (const evil of ["=HYPERLINK(\"http://x\",\"click\")", "+1+1", "-2+3", "@SUM(A1)", "\t=1"]) {
    const cell = csvCell(evil);
    assert.ok(cell.startsWith("'") || cell.startsWith("\"'"), `${evil} -> ${cell}`);
  }
  assert.equal(csvCell(-2), "-2", "real numbers stay numbers");
});

test("files open in Excel with names intact", () => {
  const out = toCsv([["Zoë", 1]]);
  assert.ok(out.startsWith("\uFEFF"), "UTF-8 BOM");
  assert.ok(out.endsWith("\r\n"));
});

const problems = [
  { id: "p1", position: 1, prompt: "3 x 12?", rubric: [{ id: "c1", criterion: "Method", points: 5 }, { id: "c2", criterion: "Answer", points: 5 }], max_points: "10" },
  { id: "p2", position: 2, prompt: "50 - 36?", rubric: [{ id: "c1", criterion: "Answer", points: 5 }], max_points: "5" },
];
const students = [
  { id: "s1", display_name: "Ava", created_at: "2026-12-17T09:00:00Z" },
  { id: "s2", display_name: "=cmd|' /C calc'!A0", created_at: "2026-12-17T09:01:00Z" },
];
const subs = [
  { student_id: "s1", problem_id: "p1", status: "graded", score: "7.5", max_score: "10", grader_mode: "real", created_at: "2026-12-17T09:05:00Z", finished_at: "2026-12-17T09:05:03Z",
    feedback: { summary: "Good", criteria: [{ id: "c1", awarded: 5 }, { id: "c2", awarded: 2.5 }], transcription: "3 x 12 = 36\n36" } },
  { student_id: "s1", problem_id: "p2", status: "graded", score: "4", max_score: "5", grader_mode: "teacher", created_at: "2026-12-17T09:06:00Z", finished_at: "2026-12-17T09:06:03Z",
    feedback: { summary: "Close", criteria: [{ id: "c1", awarded: 4 }], teacherOverride: { reason: "units" } } },
  { student_id: "s2", problem_id: "p1", status: "failed", score: null, max_score: null, grader_mode: null, created_at: "2026-12-17T09:07:00Z", finished_at: null, feedback: null },
];
const lines = (csv: string) => csv.replace(/^\uFEFF/, "").trimEnd().split("\r\n");

test("gradebook: one row per student; unmarked is blank, not zero, and the notes say why", () => {
  const [head, ava, evil] = lines(gradebookCsv(problems, students, subs));
  assert.equal(head, "Student,Q1 (out of 10),Q2 (out of 5),Total,Out of,Percent,Questions marked,Notes");
  assert.equal(ava, "Ava,7.5,4,11.5,15,76.67,2/2,Q2 marked by teacher");
  assert.equal(evil, "'=cmd|' /C calc'!A0,,,0,15,0,0/2,Q1 needs review; Q2 not submitted");
});

test("detailed: every answer, with criteria and what the grader read", () => {
  const rows = lines(detailedCsv(problems, students, subs));
  assert.equal(rows.length, 1 + students.length * problems.length);
  assert.ok(rows[1].includes("Method: 5/5; Answer: 2.5/5"));
  assert.ok(rows[1].includes("Auto-grader"));
  assert.ok(rows[1].includes("3 x 12 = 36 | 36"));
  assert.ok(rows[2].includes("Teacher") && rows[2].includes("units"));
  assert.ok(rows[3].includes("needs review"));
  assert.ok(rows[4].includes("not submitted"));
});

test("export filenames are safe and recognisable", () => {
  const d = new Date("2026-12-17T12:00:00Z");
  assert.equal(exportFilename("Fractions & word problems — Friday!", "gradebook", d), "fractions-word-problems-friday-grades-2026-12-17.csv");
  assert.equal(exportFilename("???", "detailed", d), "assignment-answers-2026-12-17.csv");
});

/**
 * The pure parts of teacher-style learning. The database side (overrides that
 * become corrections, re-marking) is in lib/queue.test.ts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { canTeach, feedbackForStudent, toCorrection, type CorrectionRow } from "./learning";

test("only a correction with something to learn from teaches", () => {
  const base = { modelScore: 8.5, transcription: "3 x 12 = 36", teacherScore: 7, reason: null };
  assert.equal(canTeach(base), true, "changed score");
  assert.equal(canTeach({ ...base, teacherScore: 8.5 }), false, "same score, no reason: nothing to learn");
  assert.equal(canTeach({ ...base, teacherScore: 8.5, reason: "Yes, the copy slip is half the answer marks" }), true, "confirmed, with a reason");
  assert.equal(canTeach({ ...base, modelScore: null }), false, "a failed grade has no grade to correct");
  assert.equal(canTeach({ ...base, transcription: "  " }), false, "nothing was read");
});

const row: CorrectionRow = {
  id: "s1",
  problem_id: "p1",
  position: 2,
  prompt: "Maya has $50...",
  rubric: [
    { id: "c1", criterion: "Method", points: 5 },
    { id: "c2", criterion: "Answer", points: 5 },
  ],
  score: "6",
  max_score: "10",
  display_name: "Leo",
  feedback: {
    transcription: "50 - 36 = 14 | $41",
    teacherOverride: {
      modelScore: 8,
      modelCriteria: [{ id: "c1", awarded: 5 }, { id: "c2", awarded: 3 }],
      modelMode: "real",
      previousScore: 8,
      reason: "wrong is wrong",
      teach: true,
      at: "2026-12-17T10:00:00Z",
    },
  },
};

test("a stored override becomes what the grader sees", () => {
  const c = toCorrection(row, "p1")!;
  assert.equal(c.sameProblem, true);
  assert.equal(c.modelScore, 8);
  assert.equal(c.teacherScore, 6);
  assert.deepEqual(c.modelCriteria, [
    { criterion: "Method", points: 5, awarded: 5 },
    { criterion: "Answer", points: 5, awarded: 3 },
  ]);
  assert.equal(toCorrection(row, "p-other")!.sameProblem, false);
});

test("a switched-off or ungradeable override is not a correction", () => {
  const off = structuredClone(row);
  off.feedback!.teacherOverride!.teach = false;
  assert.equal(toCorrection(off, "p1"), null);
  const unread = structuredClone(row);
  unread.feedback!.transcription = null;
  assert.equal(toCorrection(unread, "p1"), null);
});

test("students never see whose correction their grade followed", () => {
  const fb = {
    summary: "Nice",
    criteria: [{ id: "c1", awarded: 4, note: "ok" }],
    transcription: "3 x 12",
    costUsd: 0.001,
    learning: { used: 2, applied: { id: "s9", studentName: "Ava", position: 1 }, check: "matches Ava" },
    teacherOverride: { modelScore: 9, reason: "about this student", teach: true },
  };
  const out = feedbackForStudent(fb)!;
  assert.deepEqual(Object.keys(out).sort(), ["byTeacher", "criteria", "followedTeacher", "remarked", "summary"]);
  assert.ok(!JSON.stringify(out).includes("Ava"));
  assert.equal(out.followedTeacher, true);
  assert.equal(feedbackForStudent(null), null);
});

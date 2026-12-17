/**
 * Integration tests for the queue, against a real Postgres.
 *
 * The properties here are the ones the whole design leans on -- no submission is
 * ever graded twice, none is ever lost, and a failing upstream ends in "needs
 * review" rather than in limbo. They depend on locking behaviour inside
 * Postgres, so mocking the database would test nothing; these need
 * DATABASE_URL and are skipped without it.
 *
 *   npm run test:db      (uses whatever DATABASE_URL points at; rows are
 *                         created under a unique assignment and removed after)
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "./db";
import { claimJobs, drain, MAX_ATTEMPTS } from "./queue";
import { loadCorrections, remarkAssignment } from "./learning";
import {
  Grader,
  GradeRequest,
  GradeResult,
  PermanentGraderError,
  RetryableGraderError,
} from "./grader";

const HAS_DB = Boolean(process.env.DATABASE_URL);
const opts = { skip: HAS_DB ? false : "DATABASE_URL not set" };

const RUBRIC = [
  { id: "c1", criterion: "Method", points: 5 },
  { id: "c2", criterion: "Answer", points: 5 },
];

const created: string[] = [];

/** A class with `n` queued submissions. Returns the assignment id. */
async function seed(n: number): Promise<string> {
  const tag = `qtest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const [a] = await query<{ id: string }>(
    `INSERT INTO assignments (title, teacher_token, join_code) VALUES ($1,$2,$3) RETURNING id`,
    [tag, `tok-${tag}`, tag.slice(-10).toUpperCase()],
  );
  created.push(a.id);
  const [p] = await query<{ id: string }>(
    `INSERT INTO problems (assignment_id, position, prompt, rubric, max_points)
     VALUES ($1, 1, 'test problem', $2::jsonb, 10) RETURNING id`,
    [a.id, JSON.stringify(RUBRIC)],
  );
  await query(
    `WITH s AS (
       INSERT INTO students (assignment_id, display_name, session_token)
       SELECT $1, 'S' || g, $2 || '-' || g FROM generate_series(1, $3::int) g RETURNING id
     )
     INSERT INTO submissions (problem_id, student_id, work_text, status)
     SELECT $4, id, 'work', 'queued' FROM s`,
    [a.id, tag, n, p.id],
  );
  return a.id;
}

async function rows(assignmentId: string) {
  return query<{ id: string; status: string; attempts: number; score: string | null; error: string | null }>(
    `SELECT s.id, s.status, s.attempts, s.score, s.error
       FROM submissions s JOIN problems p ON p.id = s.problem_id
      WHERE p.assignment_id = $1`,
    [assignmentId],
  );
}

/** Other tests' leftovers (or a dev's real data) must not leak into a drain
 *  under test, so every drain here stops as soon as *our* rows are settled. */
async function drainUntilSettled(assignmentId: string, grader: Grader, concurrency = 4) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    await drain({ grader, concurrency, budgetMs: 4_000 });
    const r = await rows(assignmentId);
    if (r.every((x) => x.status === "graded" || x.status === "failed")) return r;
    assert.ok(Date.now() < deadline, "queue did not settle within 30s");
  }
}

function fakeGrader(fn: (req: GradeRequest, call: number) => Promise<Partial<GradeResult>> | Partial<GradeResult>): Grader & { calls: number } {
  const g = {
    mode: "mock" as const,
    calls: 0,
    async grade(req: GradeRequest): Promise<GradeResult> {
      const out = await fn(req, ++g.calls);
      return {
        score: 7,
        maxScore: 10,
        summary: "ok",
        criteria: [
          { id: "c1", awarded: 4, note: "" },
          { id: "c2", awarded: 3, note: "" },
        ],
        model: "fake",
        mode: "mock",
        ...out,
      };
    },
    async generateRubric() {
      return RUBRIC;
    },
  };
  return g;
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

after(async () => {
  if (HAS_DB && created.length) {
    await query(`DELETE FROM assignments WHERE id = ANY($1::uuid[])`, [created]);
  }
  await pool.end();
});

test("drain grades every queued submission exactly once", opts, async () => {
  const id = await seed(12);
  const g = fakeGrader(async () => (await tick(5), {}));
  const r = await drainUntilSettled(id, g);
  assert.equal(r.length, 12);
  assert.ok(r.every((x) => x.status === "graded" && x.attempts === 1 && Number(x.score) === 7));
});

test("concurrent workers never grade the same submission twice", opts, async () => {
  const id = await seed(40);
  const seen = new Map<string, number>();
  // Each fake grade records which submission it was handed, via the row's
  // unique work text, and takes long enough for the workers to overlap.
  await query(
    `UPDATE submissions s SET work_text = s.id::text
       FROM problems p WHERE p.id = s.problem_id AND p.assignment_id = $1`,
    [id],
  );
  const g = fakeGrader(async (req) => {
    seen.set(req.workText!, (seen.get(req.workText!) ?? 0) + 1);
    await tick(15);
    return {};
  });

  // Five independent drains at once -- five serverless instances, in effect.
  await Promise.all(Array.from({ length: 5 }, () => drain({ grader: g, concurrency: 3, budgetMs: 8_000 })));
  const r = await drainUntilSettled(id, g);

  const mine = r.map((x) => x.id);
  assert.equal(mine.length, 40);
  for (const sid of mine) assert.equal(seen.get(sid), 1, `submission ${sid} was graded ${seen.get(sid)} times`);
  assert.ok(r.every((x) => x.status === "graded" && x.attempts === 1));
});

test("the global ceiling holds no matter how many workers pile in", opts, async () => {
  // This is the limit that protects the model budget on serverless, where a
  // spike can start a drain per instance. Eight drains each allowed ten at a
  // time would be eighty concurrent model calls; the ceiling says six.
  const saved = process.env.MAX_GLOBAL_IN_FLIGHT;
  process.env.MAX_GLOBAL_IN_FLIGHT = "6";
  try {
    const id = await seed(60);
    let now = 0;
    let peak = 0;
    const g = fakeGrader(async () => {
      peak = Math.max(peak, ++now);
      await tick(20);
      now--;
      return {};
    });
    await Promise.all(Array.from({ length: 8 }, () => drain({ grader: g, concurrency: 10, budgetMs: 15_000 })));
    const r = await drainUntilSettled(id, g);
    assert.ok(r.every((x) => x.status === "graded" && x.attempts === 1), "everything still gets graded, once");
    assert.ok(peak <= 6, `peak concurrency was ${peak}, ceiling is 6`);
    assert.ok(peak >= 4, `peak concurrency was only ${peak} -- the ceiling is throttling far below its limit`);
  } finally {
    if (saved === undefined) delete process.env.MAX_GLOBAL_IN_FLIGHT;
    else process.env.MAX_GLOBAL_IN_FLIGHT = saved;
  }
});

test("a drain that finds the ceiling full leaves at once, and says so", opts, async () => {
  // On serverless a burst starts a drain per instance. Only a few can grade at
  // the ceiling; the rest must get out of the way immediately (and not ask for
  // a successor) instead of polling for their whole budget.
  const saved = process.env.MAX_GLOBAL_IN_FLIGHT;
  process.env.MAX_GLOBAL_IN_FLIGHT = "4";
  try {
    const id = await seed(12);
    const slow = fakeGrader(async () => (await tick(300), {}));
    const busy = drain({ grader: slow, concurrency: 4, budgetMs: 10_000 });
    await tick(150); // let it take the whole ceiling
    const t0 = Date.now();
    const extra = await drain({ grader: slow, concurrency: 4, budgetMs: 10_000 });
    assert.equal(extra.claimed, 0);
    assert.equal(extra.yielded, true, "a drain blocked by the ceiling must report that it yielded");
    assert.ok(Date.now() - t0 < 2_000, `a yielding drain took ${Date.now() - t0}ms to leave`);
    const done = await busy;
    assert.ok(!done.yielded, "the drain doing the work did not yield");
    const r = await drainUntilSettled(id, fakeGrader(() => ({})));
    assert.ok(r.every((x) => x.status === "graded" && x.attempts === 1), "nothing stranded, nothing graded twice");
  } finally {
    if (saved === undefined) delete process.env.MAX_GLOBAL_IN_FLIGHT;
    else process.env.MAX_GLOBAL_IN_FLIGHT = saved;
  }
});

test("a drain reports work it had to leave behind", opts, async () => {
  // The worker route chains a new drain when `remaining` > 0. If this number
  // were ever wrong, a backlog would silently stop being worked.
  const id = await seed(10);
  const slow = fakeGrader(async () => (await tick(400), {}));
  const report = await drain({ grader: slow, concurrency: 1, budgetMs: 1_500 });
  assert.ok(report.remaining > 0, "ran out of budget with work queued, but reported nothing remaining");
  const r = await drainUntilSettled(id, fakeGrader(() => ({})));
  assert.ok(r.every((x) => x.status === "graded"));
  const empty = await drain({ grader: slow, budgetMs: 1_000 });
  assert.equal(empty.remaining, 0);
});

test("a transient failure is retried and then succeeds", opts, async () => {
  const id = await seed(1);
  const at: number[] = [];
  const g = fakeGrader((_req, call) => {
    at.push(Date.now());
    if (call === 1) throw new RetryableGraderError("simulated 429", 429);
    return {};
  });
  // Four free slots: without a per-job backoff another slot would retry at once.
  const [row] = await drainUntilSettled(id, g, 4);
  assert.equal(row.status, "graded");
  assert.equal(row.attempts, 2);
  assert.ok(at[1] - at[0] >= 180, `retried after only ${at[1] - at[0]}ms -- backoff was skipped`);
  assert.equal(row.error, null, "a recovered job should not carry its old error");
});

test("retries are bounded: a job that keeps failing lands in 'failed'", opts, async () => {
  const id = await seed(1);
  const g = fakeGrader(() => {
    throw new RetryableGraderError("upstream down", 503);
  });
  const [row] = await drainUntilSettled(id, g, 1);
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, MAX_ATTEMPTS);
  assert.equal(g.calls, MAX_ATTEMPTS, "must not call the model more than MAX_ATTEMPTS times");
  assert.match(row.error ?? "", /upstream down/);
});

test("a permanent failure is not retried at all", opts, async () => {
  const id = await seed(1);
  const g = fakeGrader(() => {
    throw new PermanentGraderError("budget exhausted", 402);
  });
  const [row] = await drainUntilSettled(id, g, 1);
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 1);
  assert.equal(g.calls, 1, "retrying a 402 would only burn time");
});

test("a worker that dies mid-grade loses nothing", opts, async () => {
  const id = await seed(3);

  // Claim like a worker would, then "die": never complete, never fail.
  // (Scoped by retrying until we hold our own rows, in case other work exists.)
  const claimed = await claimJobs(1000);
  const mine = new Set((await rows(id)).map((r) => r.id));
  const held = claimed.filter((j) => mine.has(j.id));
  // Hand anything that was not ours straight back.
  const foreign = claimed.filter((j) => !mine.has(j.id)).map((j) => j.id);
  if (foreign.length) {
    await query(`UPDATE submissions SET status='queued', attempts=attempts-1, lease_until=NULL WHERE id = ANY($1::uuid[])`, [foreign]);
  }
  assert.equal(held.length, 3);

  // While the lease is live, nobody else may take the work.
  const g = fakeGrader(() => ({}));
  await drain({ grader: g, budgetMs: 1_500 });
  assert.ok((await rows(id)).every((r) => r.status === "grading"), "a live lease was stolen");

  // The lease expires (the worker really is dead) ...
  await query(`UPDATE submissions SET lease_until = now() - interval '1 second' WHERE id = ANY($1::uuid[])`, [[...mine]]);

  // ... and the next drain picks all three up on a second attempt.
  const r = await drainUntilSettled(id, g);
  assert.ok(r.every((x) => x.status === "graded" && x.attempts === 2));
});

// ------------------------------------------------------- teacher-style learning

/** Mark one graded row as a teacher's correction, the way the override route stores it. */
async function overrideAsTeacher(subId: string, teacherScore: number, reason: string, teach = true) {
  await query(
    `UPDATE submissions
        SET grader_mode = 'teacher', score = $2,
            feedback = feedback || jsonb_build_object('teacherOverride', jsonb_build_object(
              'modelScore', score, 'modelCriteria', feedback->'criteria', 'modelMode', grader_mode,
              'previousScore', score, 'reason', $3::text, 'teach', $4::boolean, 'at', now()))
      WHERE id = $1`,
    [subId, teacherScore, reason, teach],
  );
}

test("a teacher's correction reaches every later grade in the class", opts, async () => {
  const id = await seed(3);
  const withText = fakeGrader(() => ({ transcription: "3 x 12 = 36 | 71" }));
  const [first, ...rest] = await drainUntilSettled(id, withText);
  await overrideAsTeacher(first.id, 5, "a wrong final answer is wrong");

  const [p] = await query<{ id: string }>(`SELECT id FROM problems WHERE assignment_id = $1`, [id]);
  const corrections = await loadCorrections(id, p.id);
  assert.equal(corrections.length, 1);
  assert.equal(corrections[0].modelScore, 7);
  assert.equal(corrections[0].teacherScore, 5);
  assert.equal(corrections[0].reason, "a wrong final answer is wrong");
  assert.equal(corrections[0].sameProblem, true);

  // A correction the teacher switched off is not used.
  await overrideAsTeacher(first.id, 5, "a wrong final answer is wrong", false);
  assert.equal((await loadCorrections(id, p.id)).length, 0);
  await overrideAsTeacher(first.id, 5, "a wrong final answer is wrong", true);

  // Re-mark: the grader sees the correction, follows it, and the grade says so.
  const seen: number[] = [];
  const follower = fakeGrader((req) => {
    seen.push(req.corrections?.length ?? 0);
    return { score: 5, appliedCorrection: 0, correctionCheck: "same kind" };
  });
  assert.equal(await remarkAssignment(id), 2, "only the grader's own grades are re-marked");
  const after = await drainUntilSettled(id, follower);
  assert.equal(await remarkAssignment(id), 0, "everything has now been marked with every correction");
  assert.deepEqual(seen, [1, 1]);
  const remarked = await query<any>(
    `SELECT score, grader_mode, feedback, queued_at, prev_score FROM submissions WHERE id = ANY($1::uuid[])`,
    [rest.map((r) => r.id)],
  );
  for (const r of remarked) {
    assert.equal(Number(r.score), 5);
    assert.equal(Number(r.feedback.remark.previousScore), 7, "what it was, for the teacher's report");
    assert.equal(r.feedback.learning.applied.id, first.id, "which correction it followed");
    assert.equal(r.queued_at, null);
    assert.equal(r.prev_score, null);
  }
  const teacherRow = after.find((r) => r.id === first.id)!;
  assert.equal(Number(teacherRow.score), 5, "the teacher's own mark is never re-marked");
});

test("re-marks wait behind live submissions", opts, async () => {
  const old = await seed(3);
  const [corrected] = await drainUntilSettled(old, fakeGrader(() => ({ transcription: "x" })));
  await overrideAsTeacher(corrected.id, 5, "stricter");
  assert.equal(await remarkAssignment(old), 2);
  const live = await seed(2);

  // Claim one at a time, as a busy worker with a single free slot would: the
  // order a constrained worker takes work in is the property that matters.
  const ours = new Set([...(await rows(old)), ...(await rows(live))].map((r) => r.id));
  const liveIds = new Set((await rows(live)).map((r) => r.id));
  const claimed: Awaited<ReturnType<typeof claimJobs>> = [];
  for (let i = 0; i < 50 && claimed.filter((j) => ours.has(j.id)).length < 4; i++) {
    const got = await claimJobs(1);
    if (!got.length) break;
    claimed.push(...got);
  }
  const order = claimed.filter((j) => ours.has(j.id)).map((j) => liveIds.has(j.id));
  // Hand everything back and finish it, so nothing is left leased.
  await query(`UPDATE submissions SET status='queued', attempts=attempts-1, lease_until=NULL WHERE id = ANY($1::uuid[])`, [claimed.map((j) => j.id)]);
  assert.deepEqual(order, [true, true, false, false], "both live submissions are claimed before either re-mark");
  await drainUntilSettled(old, fakeGrader(() => ({})));
  await drainUntilSettled(live, fakeGrader(() => ({})));
});

test("a re-mark that fails keeps the grade the student already had", opts, async () => {
  const id = await seed(2);
  const [corrected, keep] = await drainUntilSettled(id, fakeGrader(() => ({ score: 6, transcription: "x" })));
  await overrideAsTeacher(corrected.id, 4, "stricter");
  assert.equal(await remarkAssignment(id), 1);
  const broken = fakeGrader(() => {
    throw new PermanentGraderError("gateway 402: budget spent", 402);
  });
  const r = (await drainUntilSettled(id, broken)).find((x) => x.id === keep.id)!;
  assert.equal(r.status, "graded", "not 'needs review'");
  assert.equal(Number(r.score), 6);
  const [x] = await query<any>(`SELECT queued_at, prev_score FROM submissions WHERE id = $1`, [r.id]);
  assert.equal(x.queued_at, null);
  assert.equal(x.prev_score, null);
});

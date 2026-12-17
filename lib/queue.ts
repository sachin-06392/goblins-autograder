import { query, tx } from "./db";
import { getGrader, Grader, GradeRequest, PermanentGraderError, RubricCriterion, TeacherCorrection } from "./grader";
import { loadCorrections } from "./learning";

/**
 * A Postgres-backed work queue.
 *
 * Why not Redis/SQS/QStash: the grading path already requires Postgres for the
 * submission itself. Putting the queue in the same database means claiming a job
 * and recording its result are the same transaction -- a submission can never be
 * "graded" in the queue but "queued" in the table. One less service to deploy,
 * one less failure mode, and SKIP LOCKED has handled far more than a classroom's
 * throughput for years. Documented in docs/DECISIONS.md with the point at which
 * this stops being the right answer.
 */

export const MAX_ATTEMPTS = Number(process.env.MAX_ATTEMPTS ?? 3);
// How long a claimed job is off-limits to other workers. Must comfortably exceed
// GRADE_TIMEOUT_MS (a slow-but-alive grade must never be stolen), and is also
// the worst-case delay before a dead worker's jobs are picked back up.
const LEASE_SECONDS = Number(process.env.LEASE_SECONDS ?? 60);

/**
 * Hard ceiling on grades in flight across *every* worker and instance.
 *
 * WORKER_CONCURRENCY bounds one drain. On serverless that is not a bound at
 * all: a spike can start a drain per instance, and the model provider sees the
 * product. This is the limit that actually holds, because it is enforced where
 * all workers meet -- in the database. It is the real cost / rate-limit dial.
 */
export const maxGlobalInFlight = () => Number(process.env.MAX_GLOBAL_IN_FLIGHT ?? 32);

// How often a drain with spare capacity re-checks the queue for new work.
const IDLE_POLL_MS = Number(process.env.WORKER_IDLE_POLL_MS ?? 250);

// Arbitrary constant naming the advisory lock that serialises claims.
const CLAIM_LOCK = 727274;

export type ClaimedJob = {
  id: string;
  problem_id: string;
  student_id: string;
  image_data_url: string | null;
  work_text: string | null;
  attempts: number;
  created_at: string;
  /** Set when this is a re-mark; queue wait is measured from it. */
  queued_at: string | null;
  assignment_id: string;
  prompt: string;
  answer_key: string | null;
  rubric: RubricCriterion[];
};

/**
 * Atomically claim up to `limit` jobs.
 *
 * FOR UPDATE SKIP LOCKED is what makes this safe to run from many workers at
 * once: each worker takes rows no other worker has locked, with no coordination
 * and no chance of two workers grading the same submission.
 *
 * The WHERE clause also reclaims rows whose lease has expired -- that is the
 * recovery path for a worker (or a serverless instance) that died mid-grade.
 */
export async function claimJobs(
  limit: number,
  /** Set to true when nothing was claimed because the global ceiling is full. */
  out?: { ceilingFull?: boolean },
): Promise<ClaimedJob[]> {
  if (out) out.ceilingFull = false;
  return tx(async (c) => {
    // Serialise the count-then-claim so two workers cannot both see "room for
    // four more" and overshoot the global ceiling together. The lock is held
    // only for this short transaction (never while grading), so it costs
    // microseconds and cannot deadlock a drain.
    await c.query(`SELECT pg_advisory_xact_lock($1)`, [CLAIM_LOCK]);
    const live = await c.query(
      `SELECT count(*)::int AS n FROM submissions
        WHERE status = 'grading' AND lease_until >= now()`,
    );
    const room = maxGlobalInFlight() - Number(live.rows[0].n);
    if (room <= 0) {
      if (out) out.ceilingFull = true;
      return [];
    }
    limit = Math.min(limit, room);

    const { rows } = await c.query(
      `
      WITH claimable AS (
        SELECT s.id
        FROM submissions s
        WHERE (
                -- queued, and past its retry backoff if it has one
                (s.status = 'queued' AND (s.lease_until IS NULL OR s.lease_until <= now()))
                -- or abandoned by a worker whose lease ran out
                OR (s.status = 'grading' AND s.lease_until < now())
              )
          AND s.attempts < $2
        -- Live work first: a re-mark (queued_at set) never jumps ahead of a
        -- student waiting on their first grade.
        ORDER BY (s.queued_at IS NOT NULL), COALESCE(s.queued_at, s.created_at)
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE submissions s
         SET status      = 'grading',
             attempts    = s.attempts + 1,
             started_at  = COALESCE(s.started_at, now()),
             lease_until = now() + ($3 || ' seconds')::interval
        FROM claimable cl, problems p
       WHERE s.id = cl.id
         AND p.id = s.problem_id
      RETURNING s.id, s.problem_id, s.student_id, s.image_data_url, s.work_text,
                s.attempts, s.created_at, s.queued_at,
                p.assignment_id, p.prompt, p.answer_key, p.rubric
      `,
      [limit, MAX_ATTEMPTS, LEASE_SECONDS],
    );
    return rows as ClaimedJob[];
  });
}

export async function completeJob(
  id: string,
  result: {
    score: number;
    maxScore: number;
    summary: string;
    criteria: Array<{ id: string; awarded: number; note: string }>;
    model: string;
    mode: string;
    transcription?: string;
    answerCheck?: string;
    costUsd?: number;
    appliedCorrection?: number;
    correctionCheck?: string;
  },
  timing: { queueWaitMs: number; gradeMs: number },
  corrections: TeacherCorrection[] = [],
) {
  const applied = result.appliedCorrection !== undefined ? corrections[result.appliedCorrection] : undefined;
  await query(
    `UPDATE submissions
        SET status = 'graded',
            score = $2, max_score = $3,
            -- A re-mark records the score it replaced, for the teacher's report.
            feedback = $4::jsonb || CASE WHEN prev_score IS NULL THEN '{}'::jsonb
                         ELSE jsonb_build_object('remark', jsonb_build_object('previousScore', prev_score, 'at', now()))
                       END,
            model = $5, grader_mode = $6,
            queue_wait_ms = $7, grade_ms = $8,
            finished_at = now(), lease_until = NULL, error = NULL,
            queued_at = NULL, prev_score = NULL
      WHERE id = $1`,
    [
      id,
      result.score,
      result.maxScore,
      // transcription: what the grader read, shown to the teacher on review.
      // costUsd: what the grade cost, as the gateway reported it.
      JSON.stringify({
        summary: result.summary,
        criteria: result.criteria,
        transcription: result.transcription ?? null,
        // answerCheck: the facts the grader established before marking (prompt
        // v3), shown to the teacher next to what it read. Never to students.
        answerCheck: result.answerCheck ?? null,
        costUsd: result.costUsd ?? null,
        // Which of the teacher's corrections this grade saw and followed.
        learning: corrections.length
          ? {
              used: corrections.length,
              applied: applied
                ? { id: applied.id ?? null, studentName: applied.studentName ?? null, position: applied.position ?? null }
                : null,
              check: result.correctionCheck ?? null,
            }
          : null,
      }),
      result.model,
      result.mode,
      timing.queueWaitMs,
      timing.gradeMs,
    ],
  );
}

/**
 * Record a failed attempt. A job goes back to 'queued' if it has attempts left
 * and the error is retryable; otherwise it is parked as 'failed' so a teacher
 * sees "couldn't grade -- review by hand" rather than a silently missing score.
 */
export async function failJob(id: string, err: unknown, attempts: number) {
  const permanent = err instanceof PermanentGraderError;
  const exhausted = attempts >= MAX_ATTEMPTS;
  const terminal = permanent || exhausted;
  const message = err instanceof Error ? err.message : String(err);

  // For a retry, lease_until doubles as "not before": the row goes back to
  // 'queued' but no worker may claim it until the backoff has passed. The
  // backoff therefore belongs to the *job* -- it holds no worker slot, so one
  // struggling submission never slows down the healthy ones behind it, while a
  // provider that is rate-limiting everything sees every retry spread out.
  const retryInMs = terminal ? 0 : backoffMs(attempts);

  // A re-mark that cannot be completed puts the previous grade back: the
  // student keeps the score they already had, rather than a marked answer
  // turning into "needs review" because a re-mark failed.
  await query(
    `UPDATE submissions
        SET status = CASE WHEN $2 = 'failed' AND prev_score IS NOT NULL THEN 'graded' ELSE $2 END,
            error = $3,
            lease_until = CASE WHEN $2 = 'queued'
                               THEN now() + ($4 || ' milliseconds')::interval
                               ELSE NULL END,
            finished_at = CASE WHEN $2 = 'failed' AND prev_score IS NULL THEN now() ELSE finished_at END,
            queued_at   = CASE WHEN $2 = 'failed' THEN NULL ELSE queued_at END,
            prev_score  = CASE WHEN $2 = 'failed' THEN NULL ELSE prev_score END
      WHERE id = $1`,
    [id, terminal ? "failed" : "queued", message.slice(0, 1000), retryInMs],
  );
  return { terminal, permanent, exhausted, retryInMs };
}

/** Exponential backoff with jitter, so a 429 does not cause a retry stampede. */
export function backoffMs(attempt: number): number {
  const base = Math.min(8000, 400 * 2 ** (attempt - 1));
  return Math.round(base * (0.5 + Math.random()));
}

export type DrainOptions = {
  /** Max jobs graded concurrently by this worker. The cost/latency dial. */
  concurrency?: number;
  /** Stop after this long, so a serverless invocation returns before its limit. */
  budgetMs?: number;
  /** Stop once this many jobs are done (used by tests). */
  maxJobs?: number;
  signal?: AbortSignal;
  /** Override the grader. Tests use this to inject precise failures. */
  grader?: Grader;
};

export type DrainReport = {
  claimed: number;
  graded: number;
  failed: number;
  retried: number;
  elapsedMs: number;
  /** Jobs still waiting when this drain stopped. Non-zero means it ran out of
   *  time budget, not out of work -- the caller must start another drain. */
  remaining: number;
  /** True when this drain stopped because other live drains were already
   *  grading at the global ceiling. Those drains carry on and hand off when
   *  they finish (the worker route's chain), so the caller must NOT start
   *  another drain for this one: that would just bounce off the ceiling again. */
  yielded?: boolean;
};

/**
 * Drain the queue until it is empty, the time budget runs out, or we are
 * aborted. Returns a report rather than logging, so both the HTTP worker route
 * and the standalone worker can present it however they like.
 */
export async function drain(opts: DrainOptions = {}): Promise<DrainReport> {
  const concurrency = Math.max(1, opts.concurrency ?? Number(process.env.WORKER_CONCURRENCY ?? 16));
  const budgetMs = opts.budgetMs ?? Number(process.env.WORKER_BUDGET_MS ?? 25_000);
  const started = Date.now();
  const grader = opts.grader ?? getGrader();

  const report: DrainReport = { claimed: 0, graded: 0, failed: 0, retried: 0, elapsedMs: 0, remaining: 0 };
  const inFlight = new Set<Promise<void>>();

  const timeLeft = () => budgetMs - (Date.now() - started);

  // One lookup per problem per drain, not per job: a spike of thirty
  // submissions to one problem shares a single query. A correction made while
  // this drain runs is picked up by the next one.
  const correctionsCache = new Map<string, Promise<TeacherCorrection[]>>();
  const correctionsFor = (job: ClaimedJob) => {
    const key = job.problem_id;
    if (!correctionsCache.has(key)) {
      correctionsCache.set(
        key,
        // Learning is an improvement, never a dependency: if the lookup fails,
        // grade without it rather than fail the student's submission.
        loadCorrections(job.assignment_id, job.problem_id).catch(() => []),
      );
    }
    return correctionsCache.get(key)!;
  };

  async function runJob(job: ClaimedJob) {
    const queueWaitMs = Date.now() - new Date(job.queued_at ?? job.created_at).getTime();
    const t0 = Date.now();
    const corrections = await correctionsFor(job);
    const req: GradeRequest = {
      prompt: job.prompt,
      answerKey: job.answer_key,
      rubric: Array.isArray(job.rubric) ? job.rubric : [],
      imageDataUrl: job.image_data_url,
      workText: job.work_text,
      corrections,
    };
    try {
      const result = await grader.grade(req);
      await completeJob(job.id, result, { queueWaitMs, gradeMs: Date.now() - t0 }, corrections);
      report.graded++;
    } catch (err) {
      const outcome = await failJob(job.id, err, job.attempts);
      if (outcome.terminal) report.failed++;
      else report.retried++; // re-queued with a not-before; see failJob
    }
  }

  while (timeLeft() > 1000 && !opts.signal?.aborted) {
    if (opts.maxJobs && report.graded + report.failed >= opts.maxJobs) break;

    const slots = concurrency - inFlight.size;
    if (slots <= 0) {
      await Promise.race(inFlight);
      continue;
    }

    const claim: { ceilingFull?: boolean } = {};
    const jobs = await claimJobs(slots, claim);
    if (jobs.length === 0) {
      if (inFlight.size > 0) {
        // Free slots, nothing to claim right now, grades still running. Look
        // again shortly rather than only when a running grade finishes --
        // otherwise a submission that arrives a moment from now waits behind
        // somebody else's slow grade while a slot sits idle. (Measured: this
        // was worth ~4s of p95 queue wait on a single quiet class.)
        await Promise.race([...inFlight, new Promise((r) => setTimeout(r, IDLE_POLL_MS))]);
        continue;
      }
      // Nothing claimed and nothing of ours in flight.
      if (claim.ceilingFull) {
        // Other live drains are grading at the global ceiling. They keep
        // claiming until their budget runs out and then hand off to a new
        // drain, so this one adds nothing by staying -- and it used to stay,
        // polling the database for its whole budget. Under a burst every
        // instance's nudge started one of these, which kept serverless
        // instances busy for 25s each and made the platform start fresh ones
        // (measured on Vercel: 56 cold starts in a burst of 150). If a drain
        // holding the ceiling dies instead, its leases expire and the next
        // student poll restarts grading (app/api/submissions GET).
        report.yielded = true;
        break;
      }
      // Room under the ceiling but nothing claimable: the queue is empty, or
      // what is left is waiting out a retry backoff -- in which case wait
      // briefly and claim it when it comes due, rather than strand it.
      if ((await queueDepth()).queued === 0) break;
      await new Promise((r) => setTimeout(r, IDLE_POLL_MS));
      continue;
    }

    report.claimed += jobs.length;
    for (const job of jobs) {
      const p = runJob(job).finally(() => inFlight.delete(p));
      inFlight.add(p);
    }
  }

  await Promise.allSettled(inFlight);
  report.remaining = (await queueDepth()).queued;
  report.elapsedMs = Date.now() - started;
  return report;
}

export async function queueDepth(): Promise<{ queued: number; grading: number }> {
  const rows = await query<{ status: string; n: string }>(
    `SELECT status, count(*) AS n FROM submissions
      WHERE status IN ('queued','grading') GROUP BY status`,
  );
  const get = (s: string) => Number(rows.find((r) => r.status === s)?.n ?? 0);
  return { queued: get("queued"), grading: get("grading") };
}

import { NextRequest, NextResponse } from "next/server";
import { one, query } from "@/lib/db";
import { currentMode } from "@/lib/grader";
import { MAX_ATTEMPTS, maxGlobalInFlight } from "@/lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Pipeline health, computed in Postgres rather than shipped to an APM.
 *
 * `since` (seconds, default 900) windows the percentiles so a load test reads
 * only its own run. The load harness snapshots this before and after, and the
 * ship/no-ship thresholds in load/thresholds.json are evaluated against it.
 */
export async function GET(req: NextRequest) {
  const since = Math.max(1, Number(req.nextUrl.searchParams.get("since") ?? 900));

  // Optional scope. Without it the numbers describe the whole deployment; with
  // it they describe one class -- which is what lets a load test read back its
  // *own* run even while real classes are using the same deployment.
  const rawScope = req.nextUrl.searchParams.get("assignmentId");
  const scope = rawScope && /^[0-9a-f-]{36}$/i.test(rawScope) ? rawScope : null;
  if (rawScope && !scope) {
    return NextResponse.json({ error: "assignmentId must be a uuid" }, { status: 400 });
  }
  const scoped = (n: number) =>
    `($${n}::uuid IS NULL OR problem_id IN (SELECT id FROM problems WHERE assignment_id = $${n}::uuid))`;

  const [depth, latency, outcomes, oldest] = await Promise.all([
    query<{ status: string; n: string }>(
      `SELECT status, count(*) AS n FROM submissions WHERE ${scoped(1)} GROUP BY status`,
      [scope],
    ),
    one<Record<string, string | null>>(
      `SELECT
         count(*)                                                              AS graded,
         percentile_disc(0.50) WITHIN GROUP (ORDER BY queue_wait_ms)           AS queue_p50,
         percentile_disc(0.95) WITHIN GROUP (ORDER BY queue_wait_ms)           AS queue_p95,
         percentile_disc(0.99) WITHIN GROUP (ORDER BY queue_wait_ms)           AS queue_p99,
         max(queue_wait_ms)                                                    AS queue_max,
         percentile_disc(0.50) WITHIN GROUP (ORDER BY grade_ms)                AS grade_p50,
         percentile_disc(0.95) WITHIN GROUP (ORDER BY grade_ms)                AS grade_p95,
         percentile_disc(0.99) WITHIN GROUP (ORDER BY grade_ms)                AS grade_p99,
         max(grade_ms)                                                         AS grade_max,
         percentile_disc(0.50) WITHIN GROUP (ORDER BY queue_wait_ms + grade_ms) AS total_p50,
         percentile_disc(0.95) WITHIN GROUP (ORDER BY queue_wait_ms + grade_ms) AS total_p95,
         percentile_disc(0.99) WITHIN GROUP (ORDER BY queue_wait_ms + grade_ms) AS total_p99,
         -- What the grades cost, as the gateway reported it per call. Only real
         -- grades carry a cost; the mock and teacher marks are free.
         sum((feedback ->> 'costUsd')::numeric)                                AS cost_usd,
         count(*) FILTER (WHERE (feedback ->> 'costUsd') IS NOT NULL)          AS costed
       FROM submissions
       WHERE status = 'graded' AND finished_at > now() - ($1 || ' seconds')::interval
         AND ${scoped(2)}`,
      [since, scope],
    ),
    one<Record<string, string | null>>(
      `SELECT
         count(*) FILTER (WHERE status = 'graded')                AS graded,
         count(*) FILTER (WHERE status = 'failed')                AS failed,
         count(*) FILTER (WHERE attempts > 1)                     AS retried,
         count(*) FILTER (WHERE attempts >= $2 AND status='failed') AS exhausted,
         avg(attempts)                                            AS avg_attempts
       FROM submissions
       WHERE finished_at > now() - ($1 || ' seconds')::interval
         AND ${scoped(3)}`,
      [since, MAX_ATTEMPTS, scope],
    ),
    one<{ age_ms: string | null }>(
      `SELECT round(EXTRACT(EPOCH FROM (now() - min(COALESCE(queued_at, created_at)))) * 1000) AS age_ms
         FROM submissions WHERE status IN ('queued','grading') AND ${scoped(1)}`,
      [scope],
    ),
  ]);

  const n = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));
  const count = (s: string) => Number(depth.find((d) => d.status === s)?.n ?? 0);

  const graded = Number(outcomes?.graded ?? 0);
  const failed = Number(outcomes?.failed ?? 0);
  const settled = graded + failed;

  return NextResponse.json(
    {
      mode: currentMode(),
      windowSeconds: since,
      scope: scope ? { assignmentId: scope } : "deployment",
      queue: {
        queued: count("queued"),
        grading: count("grading"),
        // How long the oldest unfinished submission has been waiting. This is
        // the single most useful number during a spike: if it keeps climbing,
        // arrival rate has overtaken service rate.
        oldestPendingMs: n(oldest?.age_ms ?? null),
      },
      totals: {
        graded: count("graded"),
        failed: count("failed"),
      },
      window: {
        graded,
        failed,
        retried: Number(outcomes?.retried ?? 0),
        exhausted: Number(outcomes?.exhausted ?? 0),
        avgAttempts: outcomes?.avg_attempts ? Number(outcomes.avg_attempts) : null,
        failureRate: settled > 0 ? failed / settled : 0,
      },
      latencyMs: {
        queueWait: {
          p50: n(latency?.queue_p50),
          p95: n(latency?.queue_p95),
          p99: n(latency?.queue_p99),
          max: n(latency?.queue_max),
        },
        grade: {
          p50: n(latency?.grade_p50),
          p95: n(latency?.grade_p95),
          p99: n(latency?.grade_p99),
          max: n(latency?.grade_max),
        },
        // What the student actually experiences: submit -> score on screen.
        endToEnd: {
          p50: n(latency?.total_p50),
          p95: n(latency?.total_p95),
          p99: n(latency?.total_p99),
        },
      },
      // Spend over the window, from the per-grade cost the gateway reports.
      cost: {
        totalUsd: latency?.cost_usd ? Number(latency.cost_usd) : 0,
        costedGrades: Number(latency?.costed ?? 0),
        perGradeUsd:
          Number(latency?.costed ?? 0) > 0 ? Number(latency!.cost_usd) / Number(latency!.costed) : null,
      },
      config: {
        workerConcurrency: Number(process.env.WORKER_CONCURRENCY ?? 16),
        maxGlobalInFlight: maxGlobalInFlight(),
        maxAttempts: MAX_ATTEMPTS,
        poolMax: Number(process.env.POOL_MAX ?? 8),
      },
    },
    { headers: { "cache-control": "no-store" } },
  );
}

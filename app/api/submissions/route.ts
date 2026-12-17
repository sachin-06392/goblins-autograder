import { after, NextRequest, NextResponse } from "next/server";
import { query, one } from "@/lib/db";
import { kickWorker, STALE_AFTER_MS } from "@/lib/kick";
import { feedbackForStudent } from "@/lib/learning";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The response returns in milliseconds; this headroom is for the `after()` nudge
// below, which stays attached to a drain that can run for WORKER_BUDGET_MS.
export const maxDuration = 60;

// Vercel rejects request bodies over 4.5MB before they reach a function, so the
// app's own limit sits below that and fails with a readable 413 of its own. A
// whiteboard of line art is typically 50-300KB.
const MAX_IMAGE_BYTES = Number(process.env.MAX_IMAGE_BYTES ?? 4 * 1024 * 1024);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// True until this server instance has answered its first submission: lets the
// load test tell a cold start from a slow request (see Server-Timing below).
let coldInstance = true;

/**
 * Accept a submission.
 *
 * This handler does as little as possible on purpose: validate, insert one row,
 * return. It never calls the model. That is what lets a spike of 30 submissions
 * land in well under a second each while the expensive work drains behind the
 * queue -- and it is why the load test measures *two* things separately
 * (accept latency and time-to-graded) rather than one.
 */
export async function POST(req: NextRequest) {
  const t0 = performance.now();
  const cold = coldInstance;
  coldInstance = false;
  const timing: { dbMs?: number } = {};
  const res = await accept(req, timing);
  // Server-Timing: where the time went, from the server's side, on every
  // answer (refusals too). The load test reads it to separate network, upload
  // and cold starts from database time.
  res.headers.set(
    "server-timing",
    [
      timing.dbMs !== undefined ? `db;dur=${timing.dbMs.toFixed(1)}` : null,
      `app;dur=${(performance.now() - t0).toFixed(1)}`,
      cold ? "cold" : null,
    ]
      .filter(Boolean)
      .join(", "),
  );
  return res;
}

async function accept(req: NextRequest, timing: { dbMs?: number }): Promise<NextResponse> {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const problemId = String(body?.problemId ?? "");
  const imageDataUrl: string | null = body?.imageDataUrl ? String(body.imageDataUrl) : null;
  const workText: string | null = body?.workText ? String(body.workText).slice(0, 2000) : null;

  if (!problemId) return NextResponse.json({ error: "problemId is required" }, { status: 400 });
  if (!UUID.test(problemId)) return NextResponse.json({ error: "unknown problem" }, { status: 404 });
  if (!imageDataUrl && !workText) {
    return NextResponse.json({ error: "nothing submitted" }, { status: 400 });
  }
  if (imageDataUrl) {
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(imageDataUrl)) {
      return NextResponse.json({ error: "image must be a png/jpeg/webp data URL" }, { status: 400 });
    }
    if (imageDataUrl.length > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: "image too large" }, { status: 413 });
    }
  }

  // Identify the student. Load tooling passes an explicit token so it can drive
  // many students from one process; the browser sends its class cookies (one per
  // class joined, goblins_s_<join code>). A token only ever matches its own
  // student, and the statement below also requires that student to be in this
  // problem's class -- so offering every class cookie grants nothing extra.
  const headerToken = req.headers.get("x-student-token");
  const tokens = headerToken
    ? [headerToken]
    : req.cookies
        .getAll()
        .filter((c) => c.name.startsWith("goblins_s_"))
        .map((c) => c.value);
  if (tokens.length === 0) return NextResponse.json({ error: "not joined to this class" }, { status: 401 });

  // Check the problem, check the student, and queue the work in ONE round trip.
  // This is the request every student makes at once when the bell goes, and it
  // used to be three sequential queries; under a burst each extra trip is time
  // spent holding a pooled connection that the next student is waiting for.
  // ON CONFLICT makes re-submitting the same problem idempotent-ish: the student
  // replaces their work and it is re-queued, rather than erroring or duplicating.
  const tDb = performance.now();
  const rows = await query<{ id: string; status: string }>(
    `INSERT INTO submissions (problem_id, student_id, image_data_url, work_text, status)
     SELECT p.id, s.id, $3, $4, 'queued'
       FROM problems p
       JOIN students s ON s.assignment_id = p.assignment_id
      WHERE p.id = $1 AND s.session_token = ANY($2::text[])
      LIMIT 1
     ON CONFLICT (problem_id, student_id) DO UPDATE
       SET image_data_url = EXCLUDED.image_data_url,
           work_text      = EXCLUDED.work_text,
           status         = 'queued',
           attempts       = 0,
           score = NULL, max_score = NULL, feedback = NULL, error = NULL,
           lease_until = NULL, started_at = NULL, finished_at = NULL,
           queued_at = NULL, prev_score = NULL,
           created_at = now()
     RETURNING id, status`,
    [problemId, tokens, imageDataUrl, workText],
  );
  timing.dbMs = performance.now() - tDb;

  if (rows.length === 0) {
    // Nothing queued: say which check failed (this path costs a second query,
    // but only for requests that were going to be refused anyway).
    const known = await one(`SELECT 1 FROM problems WHERE id = $1`, [problemId]);
    if (!known) return NextResponse.json({ error: "unknown problem" }, { status: 404 });
    return NextResponse.json({ error: "not joined to this class" }, { status: 401 });
  }

  // Nudge a worker *after* the response has been sent. `after()` matters on
  // serverless: a bare un-awaited fetch can be frozen with the function the
  // moment the response goes out, so the nudge would silently never arrive.
  // The student's response still never waits on grading, and if the nudge is
  // lost anyway the cron worker picks the job up.
  const origin = req.nextUrl.origin;
  after(() => kickWorker(origin, "submit"));

  return NextResponse.json({ submissionId: rows[0].id, status: rows[0].status }, { status: 202 });
}

/** Poll one submission. GET /api/submissions?id=... */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

  const row = await one<any>(
    `SELECT id, status, score, max_score, feedback, attempts, error,
            queue_wait_ms, grade_ms, created_at, finished_at,
            (status = 'queued'  AND COALESCE(queued_at, created_at) < now() - ($2 || ' milliseconds')::interval) AS stale_queued,
            (status = 'grading' AND lease_until < now())                                    AS lease_expired
       FROM submissions WHERE id = $1`,
    [id, STALE_AFTER_MS],
  );
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Self-healing: the person waiting on a job is the best possible watchdog for
  // it. If this submission has sat in the queue too long (its nudge was lost),
  // or its worker died holding the lease, the poll itself starts a new drain.
  const { stale_queued, lease_expired, ...body } = row;
  if (stale_queued || lease_expired) {
    const origin = req.nextUrl.origin;
    after(() => kickWorker(origin, "recover"));
  }

  return NextResponse.json(
    { ...body, feedback: feedbackForStudent(body.feedback) },
    { headers: { "cache-control": "no-store" } },
  );
}

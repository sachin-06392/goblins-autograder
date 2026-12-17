import { NextRequest, NextResponse } from "next/server";
import { one, query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string; id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One submission, for the teacher who owns the assignment.
 *
 * The class report deliberately leaves the whiteboard image out (thirty PNGs on
 * every poll would be absurd), so this is where a teacher actually *looks* at a
 * piece of work. The join on teacher_token is the authorisation: a submission id
 * alone gets you nothing.
 */
async function load(token: string, id: string) {
  if (!UUID.test(id)) return null;
  return one<any>(
    `SELECT s.id, s.status, s.score, s.max_score, s.feedback, s.error, s.attempts,
            s.image_data_url, s.work_text, s.grader_mode, s.model,
            s.queue_wait_ms, s.grade_ms, s.created_at, s.finished_at,
            st.display_name AS student_name,
            p.position, p.prompt, p.answer_key, p.rubric, p.max_points
       FROM submissions s
       JOIN problems p     ON p.id = s.problem_id
       JOIN assignments a  ON a.id = p.assignment_id
       JOIN students st    ON st.id = s.student_id
      WHERE s.id = $1 AND a.teacher_token = $2`,
    [id, token],
  );
}

export async function GET(_req: NextRequest, ctx: Ctx) {
  const { token, id } = await ctx.params;
  const row = await load(token, id);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(row, { headers: { "cache-control": "no-store" } });
}

/**
 * Teacher override. Body: { score: number, note?: string }
 *
 * An auto-grader that cannot be corrected asks a teacher to trust it
 * completely, and no teacher should. This is the release valve: any score can
 * be replaced, and it is the only way out of "needs review". The override is
 * recorded as grader_mode='teacher' so it is never mistaken for a model grade --
 * which also makes every override a free labelled example for measuring the
 * model's accuracy later.
 */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { token, id } = await ctx.params;
  const row = await load(token, id);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const max = Number(row.max_points);
  const score = Number(body?.score);
  if (!Number.isFinite(score) || score < 0 || score > max) {
    return NextResponse.json({ error: `score must be between 0 and ${max}` }, { status: 400 });
  }
  if (row.status === "queued" || row.status === "grading") {
    return NextResponse.json({ error: "still being graded — try again in a moment" }, { status: 409 });
  }

  const note = body?.note ? String(body.note).slice(0, 500) : "";
  const feedback = {
    ...(row.feedback ?? {}),
    summary: note || "Marked by your teacher.",
    teacherOverride: { previousScore: row.score === null ? null : Number(row.score), previousMode: row.grader_mode },
  };

  await query(
    `UPDATE submissions
        SET status = 'graded', score = $2, max_score = $3, feedback = $4::jsonb,
            grader_mode = 'teacher', model = NULL, error = NULL,
            finished_at = COALESCE(finished_at, now())
      WHERE id = $1`,
    [id, score, max, JSON.stringify(feedback)],
  );

  return NextResponse.json({ ok: true, score, maxScore: max });
}

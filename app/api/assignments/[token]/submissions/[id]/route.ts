import { NextRequest, NextResponse } from "next/server";
import { one, query } from "@/lib/db";
import { canTeach, type TeacherOverride } from "@/lib/learning";
import { followCorrection } from "@/lib/grader/real";
import type { RubricCriterion } from "@/lib/grader";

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
 * Teacher override. Body: { score: number, reason?: string, teach?: boolean }
 *                   or    { teach: boolean }   -- turn learning on/off only
 *
 * An auto-grader that cannot be corrected asks a teacher to trust it
 * completely, and no teacher should. This is the release valve: any score can
 * be replaced, and it is the only way out of "needs review". The override is
 * recorded as grader_mode='teacher' so it is never mistaken for a model grade.
 *
 * It is also how the grader learns this teacher's style (lib/learning.ts):
 * the override keeps what the grader originally gave, so every later grade in
 * the class can be shown "you gave 8.5, the teacher gave 7, because ...".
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
  if (row.status === "queued" || row.status === "grading") {
    return NextResponse.json({ error: "still being graded — try again in a moment" }, { status: 409 });
  }

  const prior: TeacherOverride | undefined = row.feedback?.teacherOverride;

  // Learning on/off for an existing override, without touching the score.
  if (body?.score === undefined && typeof body?.teach === "boolean") {
    if (!prior) return NextResponse.json({ error: "nothing to learn from: the score was not changed" }, { status: 400 });
    const teach =
      body.teach &&
      canTeach({
        modelScore: prior.modelScore,
        transcription: row.feedback?.transcription,
        teacherScore: Number(row.score),
        reason: prior.reason,
      });
    await query(
      `UPDATE submissions SET feedback = jsonb_set(feedback, '{teacherOverride,teach}', to_jsonb($2::boolean)) WHERE id = $1`,
      [id, teach],
    );
    return NextResponse.json({ ok: true, teach });
  }

  const max = Number(row.max_points);
  const score = Number(body?.score);
  if (!Number.isFinite(score) || score < 0 || score > max) {
    return NextResponse.json({ error: `score must be between 0 and ${max}` }, { status: 400 });
  }

  const reason = (body?.reason ?? body?.note) ? String(body.reason ?? body.note).trim().slice(0, 500) : "";
  const rubric: RubricCriterion[] = Array.isArray(row.rubric) ? row.rubric : [];

  // What the grader originally gave survives any number of re-overrides: it is
  // the thing the teacher is correcting, so it is what the grader learns from.
  const fromModel = row.grader_mode !== "teacher";
  const modelScore = prior ? prior.modelScore : fromModel && row.score !== null ? Number(row.score) : null;
  const modelCriteria = prior
    ? prior.modelCriteria
    : fromModel && Array.isArray(row.feedback?.criteria)
      ? row.feedback.criteria.map((c: any) => ({ id: String(c.id), awarded: Number(c.awarded) || 0 }))
      : null;

  const teach =
    body?.teach !== false &&
    canTeach({ modelScore, transcription: row.feedback?.transcription, teacherScore: score, reason: reason || null });

  const override: TeacherOverride = {
    modelScore,
    modelCriteria,
    modelMode: prior ? prior.modelMode : fromModel ? row.grader_mode : null,
    previousScore: row.score === null ? null : Number(row.score),
    reason: reason || null,
    teach,
    at: new Date().toISOString(),
  };

  // Spread the teacher's total over the criteria, so the breakdown the student
  // sees adds up to the score they see.
  const base = Array.isArray(row.feedback?.criteria) ? row.feedback.criteria : [];
  const criteria = followCorrection(base, rubric, score, "teacher");

  const feedback = {
    ...(row.feedback ?? {}),
    summary: reason || "Marked by your teacher.",
    criteria,
    teacherOverride: override,
  };
  delete (feedback as any).remark;

  await query(
    `UPDATE submissions
        SET status = 'graded', score = $2, max_score = $3, feedback = $4::jsonb,
            grader_mode = 'teacher', model = NULL, error = NULL,
            queued_at = NULL, prev_score = NULL,
            finished_at = COALESCE(finished_at, now())
      WHERE id = $1`,
    [id, score, max, JSON.stringify(feedback)],
  );

  return NextResponse.json({ ok: true, score, maxScore: max, teach });
}

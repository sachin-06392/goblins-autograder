import { NextRequest, NextResponse } from "next/server";
import { feedbackForStudent } from "@/lib/learning";
import { query } from "@/lib/db";
import { getAssignmentByJoinCode, getProblems, getStudentByToken } from "@/lib/assignments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Everything a student's device needs to resume: the problem list (rubrics
 * stripped -- students see criteria names only after grading, never the answer
 * key) plus their own submissions so far.
 */
export async function GET(req: NextRequest) {
  const code = (req.nextUrl.searchParams.get("code") ?? "").trim().toUpperCase();
  if (!code) return NextResponse.json({ error: "code is required" }, { status: 400 });

  const assignment = await getAssignmentByJoinCode(code);
  if (!assignment) return NextResponse.json({ error: "unknown class code" }, { status: 404 });

  const problems = await getProblems(assignment.id);
  const safeProblems = problems.map((p) => ({
    id: p.id,
    position: p.position,
    prompt: p.prompt,
    maxPoints: Number(p.max_points),
    criteria: (p.rubric ?? []).map((c) => ({ id: c.id, criterion: c.criterion, points: c.points })),
  }));

  const token = req.cookies.get(`goblins_s_${code}`)?.value;
  const student = token ? await getStudentByToken(token) : null;
  const joined = student && student.assignment_id === assignment.id ? student : null;

  const submissions = joined
    ? await query(
        `SELECT id, problem_id, status, score, max_score, feedback, error
           FROM submissions WHERE student_id = $1`,
        [joined.id],
      )
    : [];

  return NextResponse.json(
    {
      assignment: { title: assignment.title, joinCode: assignment.join_code },
      problems: safeProblems,
      student: joined ? { id: joined.id, name: joined.display_name } : null,
      // Feedback is filtered: it can carry the teacher's notes about other
      // students' work (lib/learning.ts, feedbackForStudent).
      submissions: submissions.map((s: any) => ({ ...s, feedback: feedbackForStudent(s.feedback) })),
    },
    { headers: { "cache-control": "no-store" } },
  );
}

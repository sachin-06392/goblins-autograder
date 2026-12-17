import { NextRequest, NextResponse } from "next/server";
import { createAssignment } from "@/lib/assignments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Rubrics are generated inline, one model call per problem in parallel; this
// gives a slow upstream room to answer before the platform cuts the request.
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const title = String(body?.title ?? "").trim();
  const subject = String(body?.subject ?? "math").trim();
  const gradeLevel = String(body?.gradeLevel ?? "6").trim();
  const rawProblems = Array.isArray(body?.problems) ? body.problems : [];

  const problems = rawProblems
    .map((p: any) => ({
      prompt: String(p?.prompt ?? "").trim(),
      answerKey: p?.answerKey ? String(p.answerKey).trim() : null,
    }))
    .filter((p: { prompt: string }) => p.prompt.length > 0)
    .slice(0, 12);

  if (!title) return NextResponse.json({ error: "title is required" }, { status: 400 });
  if (problems.length === 0) {
    return NextResponse.json({ error: "at least one problem is required" }, { status: 400 });
  }

  try {
    const assignment = await createAssignment({ title, subject, gradeLevel, problems });
    return NextResponse.json({
      id: assignment.id,
      teacherToken: assignment.teacher_token,
      joinCode: assignment.join_code,
      teacherUrl: `/teacher/${assignment.teacher_token}`,
    });
  } catch (err: any) {
    console.error("createAssignment failed", err);
    return NextResponse.json({ error: "could not create assignment" }, { status: 500 });
  }
}

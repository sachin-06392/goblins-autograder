import { NextRequest, NextResponse } from "next/server";
import { getAssignmentByJoinCode, getProblems, joinAssignment } from "@/lib/assignments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Student joins with a class code and a display name. Body: { code, name } */
export async function POST(req: NextRequest) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const code = String(body?.code ?? "").trim().toUpperCase();
  const name = String(body?.name ?? "").trim();
  if (!code) return NextResponse.json({ error: "class code is required" }, { status: 400 });
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });

  const assignment = await getAssignmentByJoinCode(code);
  if (!assignment) {
    return NextResponse.json({ error: "that class code doesn't exist" }, { status: 404 });
  }

  const student = await joinAssignment(assignment.id, name);
  const problems = await getProblems(assignment.id);

  const res = NextResponse.json({
    student: { id: student.id, name: student.display_name },
    assignment: { title: assignment.title, joinCode: assignment.join_code },
    problemCount: problems.length,
  });

  // The session cookie is what makes "return on a different browser" work via
  // the resume link, and what stops a student seeing another student's work.
  res.cookies.set(`goblins_s_${code}`, student.session_token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return res;
}

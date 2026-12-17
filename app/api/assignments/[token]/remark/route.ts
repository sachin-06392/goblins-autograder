import { after, NextRequest, NextResponse } from "next/server";
import { getAssignmentByTeacherToken, getProblems } from "@/lib/assignments";
import { remarkAssignment } from "@/lib/learning";
import { kickWorker } from "@/lib/kick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Re-mark the class with the teacher's corrections. Body: { problemId?: string }
 *
 * Re-queues the grader's own grades (never the teacher's) and nudges a worker.
 * Re-marks rank behind live submissions in the queue, so pressing this in the
 * middle of a lesson cannot slow down a student waiting on a first grade.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const assignment = await getAssignmentByTeacherToken(token);
  if (!assignment) return NextResponse.json({ error: "not found" }, { status: 404 });

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    // an empty body means "the whole class"
  }
  const problemId = body?.problemId ? String(body.problemId) : null;
  if (problemId) {
    const problems = await getProblems(assignment.id);
    if (!problems.some((p) => p.id === problemId)) {
      return NextResponse.json({ error: "problem not in this assignment" }, { status: 403 });
    }
  }

  const requeued = await remarkAssignment(assignment.id, problemId);
  if (requeued > 0) {
    const origin = req.nextUrl.origin;
    after(() => kickWorker(origin, "submit"));
  }
  return NextResponse.json({ requeued }, { status: 202 });
}

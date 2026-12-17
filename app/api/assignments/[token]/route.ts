import { after, NextRequest, NextResponse } from "next/server";
import {
  classReport,
  getAssignmentByTeacherToken,
  getProblems,
  updateRubric,
} from "@/lib/assignments";
import { queueDepth } from "@/lib/queue";
import { kickWorker, STALE_AFTER_MS } from "@/lib/kick";
import { currentMode } from "@/lib/grader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The teacher's whole view: assignment, problems+rubrics, and the class report. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const assignment = await getAssignmentByTeacherToken(token);
  if (!assignment) return NextResponse.json({ error: "not found" }, { status: 404 });

  const [problems, report, depth] = await Promise.all([
    getProblems(assignment.id),
    classReport(assignment.id),
    queueDepth(),
  ]);

  // Same watchdog as the student's poll: a teacher watching the report is
  // waiting on these jobs too, so their dashboard refresh re-nudges anything
  // from their own class that has been stuck in the queue.
  const now = Date.now();
  const stuck = report.submissions.some(
    (s: any) => s.status === "queued" && now - new Date(s.queued_at ?? s.created_at).getTime() > STALE_AFTER_MS,
  );
  if (stuck) {
    const origin = _req.nextUrl.origin;
    after(() => kickWorker(origin, "recover"));
  }

  return NextResponse.json(
    {
      assignment: {
        id: assignment.id,
        title: assignment.title,
        subject: assignment.subject,
        gradeLevel: assignment.grade_level,
        joinCode: assignment.join_code,
      },
      problems,
      report,
      queue: depth,
      mode: currentMode(),
    },
    { headers: { "cache-control": "no-store" } },
  );
}

/** Edit a rubric. Body: { problemId, rubric: [...] } */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const assignment = await getAssignmentByTeacherToken(token);
  if (!assignment) return NextResponse.json({ error: "not found" }, { status: 404 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const problemId = String(body?.problemId ?? "");
  const rubric = Array.isArray(body?.rubric) ? body.rubric : null;
  if (!problemId || !rubric) {
    return NextResponse.json({ error: "problemId and rubric are required" }, { status: 400 });
  }

  // Confirm the problem belongs to this teacher's assignment before writing --
  // the token authorises the assignment, not any problem id in the body.
  const problems = await getProblems(assignment.id);
  if (!problems.some((p) => p.id === problemId)) {
    return NextResponse.json({ error: "problem not in this assignment" }, { status: 403 });
  }

  const saved = await updateRubric(problemId, rubric);
  return NextResponse.json({ rubric: saved });
}

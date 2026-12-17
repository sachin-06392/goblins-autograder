import { NextRequest, NextResponse } from "next/server";
import { classReport, getAssignmentByTeacherToken, getProblems } from "@/lib/assignments";
import { detailedCsv, exportFilename, gradebookCsv } from "@/lib/csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Download the class's grades as CSV.
 *   ?format=gradebook  (default) one row per student
 *   ?format=detailed   one row per answer, with criteria, feedback and what the grader read
 * The teacher token is the authorisation, as for the rest of the report.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const assignment = await getAssignmentByTeacherToken(token);
  if (!assignment) return NextResponse.json({ error: "not found" }, { status: 404 });

  const format = req.nextUrl.searchParams.get("format") === "detailed" ? "detailed" : "gradebook";
  const [problems, report] = await Promise.all([getProblems(assignment.id), classReport(assignment.id)]);
  const body =
    format === "detailed"
      ? detailedCsv(problems as any, report.students as any, report.submissions as any)
      : gradebookCsv(problems as any, report.students as any, report.submissions as any);

  return new NextResponse(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${exportFilename(assignment.title, format)}"`,
      "cache-control": "no-store",
    },
  });
}

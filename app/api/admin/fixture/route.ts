import { NextRequest, NextResponse } from "next/server";
import { query, tx } from "@/lib/db";
import { fallbackRubric, rubricMax } from "@/lib/assignments";
import { joinCode, secretToken } from "@/lib/ids";
import { secretOk } from "@/lib/auth";
import type { RubricCriterion } from "@/lib/grader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Provision a synthetic class for load testing.
 *
 * Deliberately bypasses rubric *generation* (a fixed rubric is written straight
 * in) while using the exact same tables, queue and worker as a real class. The
 * load test is about the grading path under spike, and paying for 30 rubric
 * generations to set up each run would be the kind of cost this whole design
 * exists to avoid.
 */
export async function POST(req: NextRequest) {
  if (!secretOk(req.headers.get("x-worker-secret"))) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    /* defaults are fine */
  }

  const studentCount = Math.max(1, Math.min(500, Number(body?.students ?? 30)));
  const problemCount = Math.max(1, Math.min(20, Number(body?.problems ?? 5)));
  const label = String(body?.label ?? `loadtest-${new Date().toISOString().slice(0, 19)}`);
  const problemSet: Array<{ prompt: string; answerKey: string | null; rubric: RubricCriterion[] | null }> | null =
    Array.isArray(body?.problemSet)
      ? body.problemSet.slice(0, 20).map((p: any) => ({
          prompt: String(p?.prompt ?? "").slice(0, 2000),
          answerKey: p?.answerKey ? String(p.answerKey).slice(0, 500) : null,
          rubric: Array.isArray(p?.rubric)
            ? p.rubric.slice(0, 6).map((c: any, i: number) => ({
                id: `c${i + 1}`,
                criterion: String(c?.criterion ?? "").slice(0, 200),
                points: Math.max(0, Math.min(50, Number(c?.points) || 0)),
                full: c?.full ? String(c.full).slice(0, 400) : undefined,
                partial: c?.partial ? String(c.partial).slice(0, 400) : undefined,
                none: c?.none ? String(c.none).slice(0, 400) : undefined,
              }))
            : null,
        }))
      : null;

  const result = await tx(async (c) => {
    const { rows: aRows } = await c.query(
      `INSERT INTO assignments (title, subject, grade_level, teacher_token, join_code)
       VALUES ($1,'math','6',$2,$3) RETURNING id, teacher_token, join_code`,
      [label, secretToken(), joinCode()],
    );
    const assignment = aRows[0];

    const problemIds: string[] = [];
    for (let i = 1; i <= problemCount; i++) {
      // A real-mode load test sends real problems (and real student work for
      // them), so the model grades meaningful pairs and accuracy under load can
      // be read back. Otherwise: a placeholder problem and the default rubric.
      const given = problemSet?.[i - 1];
      const rubric = given?.rubric ?? fallbackRubric();
      const { rows } = await c.query(
        `INSERT INTO problems (assignment_id, position, prompt, answer_key, rubric, max_points)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING id`,
        [
          assignment.id,
          i,
          given?.prompt ?? `Load-test problem ${i}: a two-step word problem requiring written work.`,
          given?.answerKey ?? `answer-${i}`,
          JSON.stringify(rubric),
          rubricMax(rubric),
        ],
      );
      problemIds.push(rows[0].id);
    }

    // Bulk-insert students in one statement; 30 round trips for setup would
    // make the harness itself the slow part.
    const names = Array.from({ length: studentCount }, (_, i) => `Student ${i + 1}`);
    const tokens = Array.from({ length: studentCount }, () => secretToken(18));
    const { rows: sRows } = await c.query(
      `INSERT INTO students (assignment_id, display_name, session_token)
       SELECT $1, n, t FROM unnest($2::text[], $3::text[]) AS x(n, t)
       RETURNING id, display_name, session_token`,
      [assignment.id, names, tokens],
    );

    return {
      assignmentId: assignment.id,
      teacherToken: assignment.teacher_token,
      joinCode: assignment.join_code,
      problemIds,
      students: sRows.map((s: any) => ({ id: s.id, token: s.session_token })),
    };
  });

  return NextResponse.json(result);
}

/** Remove load-test fixtures. DELETE /api/admin/fixture?label=loadtest- (prefix) */
export async function DELETE(req: NextRequest) {
  if (!secretOk(req.headers.get("x-worker-secret"))) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }
  const prefix = req.nextUrl.searchParams.get("label") ?? "loadtest-";
  const rows = await query<{ id: string }>(
    `DELETE FROM assignments WHERE title LIKE $1 || '%' RETURNING id`,
    [prefix],
  );
  return NextResponse.json({ deleted: rows.length });
}

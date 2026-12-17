import { one, query, tx } from "./db";
import { getGrader, RubricCriterion } from "./grader";
import { joinCode, secretToken } from "./ids";

export type Assignment = {
  id: string;
  title: string;
  subject: string;
  grade_level: string;
  teacher_token: string;
  join_code: string;
  created_at: string;
};

export type Problem = {
  id: string;
  assignment_id: string;
  position: number;
  prompt: string;
  answer_key: string | null;
  rubric: RubricCriterion[];
  max_points: string | number;
};

export function rubricMax(rubric: RubricCriterion[]): number {
  return rubric.reduce((s, c) => s + (Number(c.points) || 0), 0);
}

/**
 * Create an assignment and generate a rubric per problem.
 *
 * Rubric generation is deliberately *synchronous* here, unlike grading. A
 * teacher is sitting in front of the screen waiting, there are only a handful of
 * problems, and it happens once per assignment rather than once per submission --
 * so it does not need the queue, and making the teacher wait 3 seconds is better
 * than making them refresh.
 */
export async function createAssignment(input: {
  title: string;
  subject: string;
  gradeLevel: string;
  problems: Array<{ prompt: string; answerKey?: string | null }>;
}): Promise<Assignment> {
  const grader = getGrader();

  // Generate all rubrics in parallel -- they are independent, and a 5-problem
  // assignment should not take 5x one rubric.
  const rubrics = await Promise.all(
    input.problems.map(async (p) => {
      try {
        return await grader.generateRubric({
          prompt: p.prompt,
          subject: input.subject,
          gradeLevel: input.gradeLevel,
        });
      } catch {
        // A rubric the model could not write must not block the assignment.
        // The teacher gets a sensible default they can edit, which is the whole
        // reason the rubric is editable in the first place.
        return fallbackRubric();
      }
    }),
  );

  return tx(async (c) => {
    const { rows } = await c.query(
      `INSERT INTO assignments (title, subject, grade_level, teacher_token, join_code)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [input.title, input.subject, input.gradeLevel, secretToken(), joinCode()],
    );
    const assignment = rows[0] as Assignment;

    for (let i = 0; i < input.problems.length; i++) {
      const rubric = rubrics[i];
      await c.query(
        `INSERT INTO problems (assignment_id, position, prompt, answer_key, rubric, max_points)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6)`,
        [
          assignment.id,
          i + 1,
          input.problems[i].prompt,
          input.problems[i].answerKey ?? null,
          JSON.stringify(rubric),
          rubricMax(rubric),
        ],
      );
    }
    return assignment;
  });
}

export function fallbackRubric(): RubricCriterion[] {
  return [
    {
      id: "c1",
      criterion: "Shows a correct method",
      points: 5,
      full: "The approach would reach the right answer.",
      partial: "Partly correct approach with a clear gap.",
      none: "No workable method shown.",
    },
    {
      id: "c2",
      criterion: "Reaches the correct answer",
      points: 5,
      full: "Final answer is correct and clearly marked.",
      partial: "Arithmetic slip from a correct method.",
      none: "Final answer is wrong or missing.",
    },
  ];
}

export async function getAssignmentByTeacherToken(token: string) {
  return one<Assignment>(`SELECT * FROM assignments WHERE teacher_token = $1`, [token]);
}

export async function getAssignmentByJoinCode(code: string) {
  return one<Assignment>(`SELECT * FROM assignments WHERE join_code = $1`, [
    code.trim().toUpperCase(),
  ]);
}

export async function getProblems(assignmentId: string) {
  return query<Problem>(
    `SELECT * FROM problems WHERE assignment_id = $1 ORDER BY position`,
    [assignmentId],
  );
}

export async function updateRubric(problemId: string, rubric: RubricCriterion[]) {
  // Re-id on save so the ids stay dense and stable after the teacher deletes a
  // row; the grading prompt refers to criteria by id, so they must be clean.
  const normalised = rubric.map((c, i) => ({
    id: `c${i + 1}`,
    criterion: String(c.criterion ?? "").slice(0, 200),
    points: Math.max(0, Math.min(50, Number(c.points) || 0)),
    full: c.full ? String(c.full).slice(0, 400) : undefined,
    partial: c.partial ? String(c.partial).slice(0, 400) : undefined,
    none: c.none ? String(c.none).slice(0, 400) : undefined,
  }));
  await query(
    `UPDATE problems SET rubric = $2::jsonb, max_points = $3 WHERE id = $1`,
    [problemId, JSON.stringify(normalised), rubricMax(normalised)],
  );
  return normalised;
}

/** Find-or-create a student by name within an assignment. */
export async function joinAssignment(assignmentId: string, displayName: string) {
  const name = displayName.trim().slice(0, 60);
  const existing = await one<{ id: string; session_token: string; display_name: string }>(
    `SELECT id, session_token, display_name FROM students
      WHERE assignment_id = $1 AND lower(display_name) = lower($2)`,
    [assignmentId, name],
  );
  if (existing) return existing;

  const rows = await query<{ id: string; session_token: string; display_name: string }>(
    `INSERT INTO students (assignment_id, display_name, session_token)
     VALUES ($1,$2,$3) RETURNING id, session_token, display_name`,
    [assignmentId, name, secretToken(18)],
  );
  return rows[0];
}

export async function getStudentByToken(token: string) {
  return one<{ id: string; assignment_id: string; display_name: string }>(
    `SELECT id, assignment_id, display_name FROM students WHERE session_token = $1`,
    [token],
  );
}

/** Everything the teacher report needs, in one round trip. */
export async function classReport(assignmentId: string) {
  const students = await query(
    `SELECT id, display_name, created_at FROM students
      WHERE assignment_id = $1 ORDER BY display_name`,
    [assignmentId],
  );
  const subs = await query(
    `SELECT s.id, s.student_id, s.problem_id, p.position, s.status, s.score, s.max_score,
            s.feedback, s.attempts, s.error, s.grader_mode, s.queue_wait_ms, s.grade_ms, s.created_at,
            s.finished_at, s.queued_at
       FROM submissions s
       JOIN problems p ON p.id = s.problem_id
      WHERE p.assignment_id = $1
      ORDER BY p.position`,
    [assignmentId],
  );
  return { students, submissions: subs };
}

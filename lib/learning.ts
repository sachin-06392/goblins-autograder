/**
 * Learning a teacher's marking style from their corrections.
 *
 * There is no training step and nothing is fine-tuned. When a teacher changes
 * a score, the override already records everything needed to learn from it:
 * what the grader read in that student's work, what it gave, what the teacher
 * gave instead and (optionally) why. Every later grade in the same class is
 * shown the most relevant of those corrections, and the grader is made to say
 * which one -- if any -- is about the same kind of answer before it marks. If
 * it names one, the teacher's total is applied by code (lib/grader/real.ts,
 * followCorrection), not left to the model.
 *
 * Measured on the accuracy set (scripts/accuracy/learn.ts, docs/ACCURACY.md):
 * a simulated teacher with three house rules that disagree with the default
 * marking, six corrections, held-out problems: the grader matched the
 * teacher's rules 1% of the time before and 93% after, while the other nine
 * kinds of answer stayed in range (97% -> 96%).
 *
 * Scope is one assignment (one class): there is no teacher account to carry
 * a style further, and a rule a teacher applies to one class is not
 * necessarily one they would apply to every class.
 */
import { query } from "./db";
import type { RubricCriterion, TeacherCorrection } from "./grader";

/** How many corrections one grade sees. Each costs ~120 prompt tokens. */
export const MAX_CORRECTIONS = Number(process.env.MAX_CORRECTIONS ?? 8);

/** What an override records about the grade it replaced. Stored in feedback.teacherOverride. */
export type TeacherOverride = {
  /** The grader's original total; null when the grader never produced one (a failed grade). */
  modelScore: number | null;
  modelCriteria: Array<{ id: string; awarded: number }> | null;
  modelMode: string | null;
  /** The score immediately before this override (the model's, or an earlier override's). */
  previousScore: number | null;
  reason: string | null;
  /** Whether the grader should learn from this. Off when the teacher says so, or when there is nothing to learn from. */
  teach: boolean;
  at: string;
};

export type CorrectionRow = {
  id: string;
  problem_id: string;
  position: number;
  prompt: string;
  rubric: RubricCriterion[];
  score: string | number;
  max_score: string | number;
  display_name: string;
  feedback: { transcription?: string | null; teacherOverride?: TeacherOverride } | null;
};

/**
 * Can this override teach the grader anything? Only if the grader produced a
 * grade and a transcription to learn from (a failed grade has neither), and
 * only if the teacher either changed the score or explained it -- a silent
 * "yes, that's right" carries no style.
 */
export function canTeach(o: {
  modelScore: number | null;
  transcription: string | null | undefined;
  teacherScore: number;
  reason: string | null;
}): boolean {
  if (o.modelScore === null || !o.transcription?.trim()) return false;
  return o.teacherScore !== o.modelScore || Boolean(o.reason?.trim());
}

/** A stored correction, as the grader sees it. Pure, so it can be tested without a database. */
export function toCorrection(row: CorrectionRow, currentProblemId: string): TeacherCorrection | null {
  const o = row.feedback?.teacherOverride;
  const transcription = row.feedback?.transcription;
  if (!o?.teach || o.modelScore === null || o.modelScore === undefined || !transcription) return null;
  const rubric = Array.isArray(row.rubric) ? row.rubric : [];
  return {
    id: row.id,
    studentName: row.display_name,
    position: row.position,
    sameProblem: row.problem_id === currentProblemId,
    problemPrompt: row.prompt,
    transcription,
    modelScore: Number(o.modelScore),
    modelCriteria: rubric.map((c) => ({
      criterion: c.criterion,
      points: Number(c.points) || 0,
      awarded: Number(o.modelCriteria?.find((m) => m.id === c.id)?.awarded ?? 0),
    })),
    teacherScore: Number(row.score),
    maxScore: Number(row.max_score),
    reason: o.reason,
  };
}

/**
 * The corrections one grade should see: this problem's first (the closest
 * evidence of how the teacher wants *this* rubric applied), then the rest of
 * the class's, newest first within each.
 */
export async function loadCorrections(assignmentId: string, problemId: string): Promise<TeacherCorrection[]> {
  const rows = await query<CorrectionRow>(
    `SELECT s.id, s.problem_id, p.position, p.prompt, p.rubric, s.score, s.max_score,
            st.display_name, s.feedback
       FROM submissions s
       JOIN problems p  ON p.id = s.problem_id
       JOIN students st ON st.id = s.student_id
      WHERE p.assignment_id = $1
        AND s.grader_mode = 'teacher'
        AND s.status = 'graded'
        AND (s.feedback -> 'teacherOverride' ->> 'teach') = 'true'
      ORDER BY (s.problem_id = $2) DESC, (s.feedback -> 'teacherOverride' ->> 'at') DESC
      LIMIT $3`,
    [assignmentId, problemId, MAX_CORRECTIONS],
  );
  return rows.map((r) => toCorrection(r, problemId)).filter((c): c is TeacherCorrection => c !== null);
}

/**
 * Re-queue a class's grades so they are marked again with the teacher's
 * corrections. Only the grader's own grades made before the latest correction
 * are touched: anything the teacher marked themselves is final, and anything
 * marked since already saw every correction. The old score is kept in prev_score -- the
 * teacher sees what changed, and a re-mark that fails restores it
 * (lib/queue.ts, failJob) rather than leaving a marked answer in "needs review".
 */
export async function remarkAssignment(assignmentId: string, problemId: string | null = null): Promise<number> {
  const rows = await query<{ id: string }>(
    `UPDATE submissions s
        SET status = 'queued', attempts = 0, lease_until = NULL, error = NULL,
            started_at = NULL, queued_at = now(), prev_score = s.score
       FROM problems p
      WHERE p.id = s.problem_id
        AND p.assignment_id = $1
        AND ($2::uuid IS NULL OR p.id = $2::uuid)
        AND s.status = 'graded'
        AND s.grader_mode IS DISTINCT FROM 'teacher'
        -- Only what was marked before the latest correction the grader is
        -- learning from. A grade made with every current correction already in
        -- front of it has nothing new to learn, and re-running it would only
        -- re-roll it (seen in a live test: one re-mark undid a grade that had
        -- followed the teacher). No corrections at all: nothing to re-mark.
        AND s.finished_at < (
              SELECT max((t.feedback -> 'teacherOverride' ->> 'at')::timestamptz)
                FROM submissions t JOIN problems tp ON tp.id = t.problem_id
               WHERE tp.assignment_id = $1
                 AND t.grader_mode = 'teacher'
                 AND (t.feedback -> 'teacherOverride' ->> 'teach') = 'true')
      RETURNING s.id`,
    [assignmentId, problemId],
  );
  return rows.length;
}

/**
 * Feedback as a student may see it: their marks and the words addressed to
 * them, plus whether a teacher was involved. Nothing else -- in particular not
 * `learning`, which names the classmate whose correction a grade followed, and
 * not the override's record of what the grader originally gave.
 */
export function feedbackForStudent(fb: any): {
  summary?: string;
  criteria?: Array<{ id: string; awarded: number; note: string }>;
  byTeacher?: boolean;
  remarked?: boolean;
  followedTeacher?: boolean;
} | null {
  if (!fb || typeof fb !== "object") return null;
  return {
    summary: typeof fb.summary === "string" ? fb.summary : undefined,
    criteria: Array.isArray(fb.criteria)
      ? fb.criteria.map((c: any) => ({ id: String(c.id), awarded: Number(c.awarded) || 0, note: String(c.note ?? "") }))
      : undefined,
    byTeacher: Boolean(fb.teacherOverride) || undefined,
    remarked: Boolean(fb.remark) || undefined,
    followedTeacher: Boolean(fb.learning?.applied) || undefined,
  };
}

export type RubricCriterion = {
  id: string;
  criterion: string;
  points: number;
  full?: string;
  partial?: string;
  none?: string;
};

export type GradeRequest = {
  prompt: string;
  answerKey?: string | null;
  rubric: RubricCriterion[];
  imageDataUrl?: string | null;
  workText?: string | null;
  /**
   * Earlier grades in this class that the teacher re-marked, most relevant
   * first. They teach the grader this teacher's marking style. See
   * lib/learning.ts.
   */
  corrections?: TeacherCorrection[];
};

/**
 * One teacher correction, as the grader sees it: text only (what the grader
 * read in that student's work), so learning costs tokens, not extra images.
 */
export type TeacherCorrection = {
  /** The corrected submission's id, so a grade can point back at it. */
  id?: string;
  /** Who it was, for the teacher's eyes only; never sent to the model. */
  studentName?: string;
  position?: number;
  /** True when the correction is on the same problem as the work being graded. */
  sameProblem: boolean;
  /** The corrected problem's wording; only shown when it is a different problem. */
  problemPrompt: string;
  /** What the grader read in the corrected work (its transcription). */
  transcription: string;
  /** The grader's original total and per-criterion awards. */
  modelScore: number;
  modelCriteria: Array<{ criterion: string; awarded: number; points: number }>;
  /** The teacher's total, out of maxScore. */
  teacherScore: number;
  maxScore: number;
  /** The teacher's reason, in their words. Optional. */
  reason?: string | null;
};

export type CriterionAward = {
  id: string;
  awarded: number;
  note: string;
};

export type GradeResult = {
  score: number;
  maxScore: number;
  summary: string;
  criteria: CriterionAward[];
  model: string;
  mode: GraderMode;
  /** What the call cost, as reported by the gateway. Real grader only. */
  costUsd?: number;
  /** What the grader read in the image, before judging it. Real grader only. */
  transcription?: string;
  /** Index into GradeRequest.corrections of the correction this grade followed. */
  appliedCorrection?: number;
  /** The grader's own account of whether any correction matched, and why. */
  correctionCheck?: string;
  /** The facts the grader wrote down before awarding marks (prompt v3+). */
  answerCheck?: string;
};

export type GraderMode = "real" | "mock" | "replay";

export interface Grader {
  readonly mode: GraderMode;
  grade(req: GradeRequest): Promise<GradeResult>;
  generateRubric(input: {
    prompt: string;
    subject: string;
    gradeLevel: string;
  }): Promise<RubricCriterion[]>;
}

/** Thrown for failures that are worth retrying (timeouts, 429, 5xx). */
export class RetryableGraderError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "RetryableGraderError";
  }
}

/** Thrown for failures where retrying cannot help (bad rubric, 400, refusal). */
export class PermanentGraderError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "PermanentGraderError";
  }
}

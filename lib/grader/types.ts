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

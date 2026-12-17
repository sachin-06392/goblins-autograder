import {
  Grader,
  GradeRequest,
  GradeResult,
  PermanentGraderError,
  RetryableGraderError,
  RubricCriterion,
  TeacherCorrection,
} from "./types";

// Configuration is read at call time, not import time. On Vercel that makes no
// difference; in tests it lets one process point the grader at a local stand-in
// for the gateway and change the timeout per case.
const cfg = () => ({
  url: process.env.AI_GATEWAY_URL ?? "https://ai-gateway.vercel.sh/v1/chat/completions",
  // Chosen by measurement, not by price list: on the 240-item accuracy set
  // (scripts/accuracy, docs/ACCURACY.md) it graded 95-97% of held-out answers
  // within the range a teacher would accept, against 84% for gpt-4o-mini, at a
  // fifth of the cost per grade (gpt-4o-mini bills a whiteboard image as ~37k
  // tokens). Re-run the harness before changing it.
  gradeModel: process.env.GRADE_MODEL ?? "google/gemini-3.5-flash-lite",
  rubricModel: process.env.RUBRIC_MODEL ?? "openai/gpt-4o-mini",
  // Deliberately well inside the end-to-end budget (p99 45s). A timeout equal to
  // the budget means one hung call *is* a budget breach; at 20s a hung call can
  // time out, back off and be retried and the student still sees a score in
  // time. Load test D1 is what exposed the original 45s default.
  timeoutMs: Number(process.env.GRADE_TIMEOUT_MS ?? 20_000),
});

/** The model real grades go to: GRADE_MODEL, or the measured default. */
export const gradeModel = () => cfg().gradeModel;

type ChatMessage = {
  role: "system" | "user";
  content: string | Array<Record<string, unknown>>;
};

type JsonSchema = { name: string; schema: Record<string, unknown> };

type GatewayReply = { content: string; costUsd?: number };

async function callGateway(
  model: string,
  messages: ChatMessage[],
  schema: JsonSchema,
  maxTokens = 900,
): Promise<GatewayReply> {
  const key = process.env.AI_GATEWAY_API_KEY;
  if (!key) throw new PermanentGraderError("AI_GATEWAY_API_KEY is not set");

  const { url, timeoutMs } = cfg();
  // One deadline for the whole exchange, body included. A timer cleared when
  // the headers arrive would let a stalled response body hang the worker slot
  // for as long as the upstream felt like holding the socket open.
  const signal = AbortSignal.timeout(timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens,
        temperature: 0,
        stream: false,
        // The gateway documents OpenAI-style `json_schema` structured output
        // (not the older `json_object` mode). Strict mode means the reply is
        // guaranteed to parse, so a malformed grade becomes a rare upstream
        // fault instead of a routine one we have to retry around.
        response_format: {
          type: "json_schema",
          json_schema: { name: schema.name, schema: schema.schema, strict: true },
        },
      }),
      signal,
    });
  } catch (err: any) {
    // Abort and network errors are both worth another go.
    throw new RetryableGraderError(`gateway request failed: ${err?.message ?? err}`);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const msg = `gateway ${res.status}: ${body.slice(0, 300)}`;
    // 408/409/429 and 5xx are transient. 400/401/403/404/422 are not -- and
    // neither is 402, which the gateway returns when the key's budget is spent:
    // retrying that three times per submission would only hide the real cause.
    if (res.status === 408 || res.status === 409 || res.status === 429 || res.status >= 500) {
      throw new RetryableGraderError(msg, res.status);
    }
    throw new PermanentGraderError(msg, res.status);
  }

  const json: any = await res.json().catch(() => null);
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new RetryableGraderError("gateway returned an empty completion");
  }
  // The gateway reports what each call cost; kept so spend can be measured
  // per grade rather than estimated from a price list.
  const cost = Number(json?.usage?.cost);
  return { content, costUsd: Number.isFinite(cost) ? cost : undefined };
}

function parseJson(raw: string): any {
  // Models occasionally wrap JSON in a fenced block even when asked not to.
  const cleaned = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new RetryableGraderError(`could not parse model output as JSON: ${cleaned.slice(0, 200)}`);
  }
}

const GRADE_SCHEMA: JsonSchema = {
  name: "grade",
  schema: {
    type: "object",
    // "transcription" comes first on purpose: models generate fields in schema
    // order, so the work is read before it is judged. Without it, a model can
    // "see" the expected working in a blank image (it did, in testing:
    // scripts/accuracy, see docs/ACCURACY.md).
    properties: {
      transcription: { type: "string" },
      criteria: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            awarded: { type: "number" },
            note: { type: "string" },
          },
          required: ["id", "awarded", "note"],
          additionalProperties: false,
        },
      },
      summary: { type: "string" },
    },
    required: ["transcription", "criteria", "summary"],
    additionalProperties: false,
  },
};

// Used only when the teacher has made corrections. The grader must say which
// correction (if any) matches before it awards anything: making the match an
// explicit decision is what stops one rule from leaking into unrelated work
// (measured: scripts/accuracy/learn.ts), and it tells the teacher which of
// their corrections each grade followed.
const GRADE_SCHEMA_LEARN: JsonSchema = {
  name: "grade",
  schema: {
    type: "object",
    properties: {
      transcription: { type: "string" },
      answer_check: { type: "string" },
      correction_check: { type: "string" },
      applied_correction: { type: "integer" },
      criteria: (GRADE_SCHEMA.schema.properties as any).criteria,
      summary: { type: "string" },
    },
    required: ["transcription", "answer_check", "correction_check", "applied_correction", "criteria", "summary"],
    additionalProperties: false,
  },
};

// The pre-v1 schema, kept so the accuracy harness can reproduce the baseline.
const GRADE_SCHEMA_V0: JsonSchema = {
  name: "grade",
  schema: {
    ...GRADE_SCHEMA.schema,
    properties: Object.fromEntries(
      Object.entries(GRADE_SCHEMA.schema.properties as Record<string, unknown>).filter(([k]) => k !== "transcription"),
    ),
    required: ["criteria", "summary"],
  },
};

const RUBRIC_SCHEMA: JsonSchema = {
  name: "rubric",
  schema: {
    type: "object",
    properties: {
      criteria: {
        type: "array",
        items: {
          type: "object",
          properties: {
            criterion: { type: "string" },
            points: { type: "integer" },
            full: { type: "string" },
            partial: { type: "string" },
            none: { type: "string" },
          },
          required: ["criterion", "points", "full", "partial", "none"],
          additionalProperties: false,
        },
      },
    },
    required: ["criteria"],
    additionalProperties: false,
  },
};

export const GRADE_SYSTEM = `You grade one piece of a child's handwritten maths work against a rubric.

STEP 1 - READ. Before judging anything, write in "transcription" exactly what is
written in the image, line by line, as the child wrote it, mistakes included.
Mark crossed-out lines as [crossed out]. If there is no writing, or only marks
that are not an attempt (a doodle, "idk", "?"), write "NO ATTEMPT".
Transcribe what is there, not what should be there: never fill in steps or
numbers from the problem, the answer key or the rubric.

STEP 2 - GRADE ONLY THE TRANSCRIPTION. Award each criterion from what you
transcribed. If the transcription is NO ATTEMPT, every criterion gets 0.

How teachers mark children's work, and how you must too:
- Any valid method earns full method credit, even if it is not the one in the
  rubric or answer key (repeated addition, working backwards, guess-and-check
  that is verified, reasoning in words).
- Error carried forward: one arithmetic slip costs the accuracy marks for that
  slip. Later steps that correctly use the wrong number still earn method
  credit, and a final answer that follows correctly from the slip earns the
  partial credit the rubric allows.
- Copying slip: compare the final answer line with the result the working
  actually reached. If the working is correct but the final answer is copied
  down differently (17 written as 71, 4 written as 6), that is ONE slip in the
  last line only: keep FULL method and FULL accuracy credit, and give the final
  answer half its points. Do not take marks off twice for it.
  Read the final line digit by digit: do not "correct" what the child wrote.
- Ignore crossed-out work entirely, good or bad.
- A correct final answer with no working earns the final-answer marks only.
- A wrong final answer with no working earns 0: there is no method to credit.
- Stopping partway: credit the correct steps that are shown, for method and
  accuracy; no final-answer marks unless a final answer is given.
- A wrong operation (e.g. adding where the problem needs multiplying) earns no
  method credit for that step; correct arithmetic inside a wrong method earns
  at most 1 accuracy mark.
- Never deduct for handwriting, neatness, spelling, missing units, or a missing
  "$", unless a criterion explicitly requires it.
- Never exceed a criterion's "points". Half points are allowed.

Tone: you are writing to a child. Name what they did right before what went
wrong, be specific, and never be sarcastic or discouraging. If there was no
attempt, say kindly that you could not see any working.

Reply with JSON only, in exactly this shape:
{
  "transcription": "<what is written, line by line, or NO ATTEMPT>",
  "criteria": [{ "id": "<rubric id>", "awarded": <number>, "note": "<one sentence, addressed to the student>" }],
  "summary": "<two sentences for the student: what went well, what to try next>"
}`;

const fmt = (n: number) => String(Math.round(n * 100) / 100);
const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s*\n\s*/g, " | ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};

/**
 * The teacher's corrections, as a block of the grading message.
 *
 * Placed in the user message, not the system prompt, so a class with no
 * corrections is graded by exactly the instructions the accuracy harness
 * measured. The wording matters and was chosen on the dev split
 * (scripts/accuracy/learn.ts): the teacher overrides the default conventions,
 * but only for work that shares the corrected feature, so one correction about
 * copying slips does not leak into how blank boards or full marks are graded.
 */
export function correctionsBlock(corrections: TeacherCorrection[] | undefined): string {
  if (!corrections?.length) return "";
  const lines = corrections.map((c, i) => {
    const where = c.sameProblem ? "this problem" : `another problem: "${oneLine(c.problemPrompt, 160)}"`;
    const crit = c.modelCriteria.length
      ? ` (${c.modelCriteria.map((m) => `${oneLine(m.criterion, 40)} ${fmt(m.awarded)}/${fmt(m.points)}`).join(", ")})`
      : "";
    const direction =
      c.teacherScore === c.modelScore
        ? `The teacher confirmed ${fmt(c.teacherScore)}/${fmt(c.maxScore)}.`
        : `The teacher changed it to ${fmt(c.teacherScore)}/${fmt(c.maxScore)}.`;
    return (
      `Correction ${i + 1} (${where}):\n` +
      `  The student's work read: "${oneLine(c.transcription, 300)}"\n` +
      `  You gave ${fmt(c.modelScore)}/${fmt(c.maxScore)}${crit}. ${direction}\n` +
      `  Teacher's reason: ${c.reason?.trim() ? `"${oneLine(c.reason, 300)}"` : "(none given)"}`
    );
  });
  return (
    `THIS TEACHER'S CORRECTIONS:\n` +
    `The teacher who wrote this rubric re-marked some answers you graded earlier in this class. The corrections\n` +
    `show how they want their rubric applied, and they take priority over the rubric's wording and over your\n` +
    `marking conventions -- but only for the same kind of answer.\n` +
    `After "transcription", fill in three more fields before grading:\n` +
    `- "answer_check": one sentence: the student's final answer (or "none"), the answer key's, and whether\n` +
    `  they match. Is working shown, yes or no. Corrections often depend on exactly these facts.\n` +
    `- "correction_check": one or two sentences. First name the kind of answer in front of you (what is right,\n` +
    `  what is wrong, what is missing). Then say which correction, if any, is about that same kind of answer.\n` +
    `  The teacher's reason defines the kind: a correction applies when what its reason describes is true of\n` +
    `  this work, however the details differ (another problem, another topic, other numbers, other\n` +
    `  operations, a different digit miscopied). Never rule a correction out because its problem is a\n` +
    `  different type: test what the reason says, nothing else. Without a reason, compare this work with the\n` +
    `  corrected work. Check the facts the reason depends on:\n` +
    `  compare the final answer with the answer key before calling it right or wrong; is working shown or\n` +
    `  not; is a slip in the calculation or in copying the result down.\n` +
    `- "applied_correction": that correction's number, or 0 if none is the same kind.\n` +
    `If you apply a correction, give the same total the teacher gave, as a share of the maximum (7/10 on a\n` +
    `10-point rubric is 7; on a 5-point rubric, 3.5), split across the criteria in the way that fits best -- even\n` +
    `where a criterion's wording would say otherwise -- and mention the teacher's rule in that criterion's note.\n` +
    `If you apply none, mark exactly as you would with no corrections at all.\n\n` +
    lines.join("\n\n") +
    `\n\n`
  );
}

function buildGradeMessages(req: GradeRequest, system: string): ChatMessage[] {
  const rubricText = req.rubric
    .map(
      (c) =>
        `- id=${c.id} | ${c.criterion} | max ${c.points} pts` +
        (c.full ? `\n    full credit: ${c.full}` : "") +
        (c.partial ? `\n    partial: ${c.partial}` : "") +
        (c.none ? `\n    no credit: ${c.none}` : ""),
    )
    .join("\n");

  const textBlock =
    `PROBLEM:\n${req.prompt}\n\n` +
    (req.answerKey ? `ANSWER KEY (not shown to the student):\n${req.answerKey}\n\n` : "") +
    `RUBRIC:\n${rubricText}\n\n` +
    (req.workText ? `STUDENT'S TYPED NOTE:\n${req.workText}\n\n` : "") +
    correctionsBlock(req.corrections) +
    `The student's handwritten work is attached as an image.`;

  const content: Array<Record<string, unknown>> = [{ type: "text", text: textBlock }];
  if (req.imageDataUrl) {
    content.push({ type: "image_url", image_url: { url: req.imageDataUrl } });
  }

  return [
    { role: "system", content: system },
    { role: "user", content },
  ];
}

const RUBRIC_SYSTEM = `You write grading rubrics for K-12 work.

Produce 2-4 criteria that a non-expert could apply consistently, covering method
and final answer separately so partial credit is possible. Point values should be
small whole numbers summing to 10 or less.

Reply with JSON only:
{ "criteria": [{ "criterion": "<short name>", "points": <int>, "full": "<what earns full credit>", "partial": "<what earns partial>", "none": "<what earns none>" }] }`;

export type RealGraderOptions = {
  /** Overrides GRADE_MODEL. Used by the accuracy harness to compare models. */
  gradeModel?: string;
  /** Overrides the grading instructions. Used by the accuracy harness. */
  gradeSystem?: string;
  maxTokens?: number;
  /**
   * false = the original schema, without the read-first "transcription" field.
   * Only for reproducing the pre-v1 baseline in the accuracy harness.
   */
  transcribe?: boolean;
};

export class RealGrader implements Grader {
  readonly mode = "real" as const;

  constructor(private readonly opts: RealGraderOptions = {}) {}

  async generateRubric(input: {
    prompt: string;
    subject: string;
    gradeLevel: string;
  }): Promise<RubricCriterion[]> {
    const { content: raw } = await callGateway(
      cfg().rubricModel,
      [
        { role: "system", content: RUBRIC_SYSTEM },
        {
          role: "user",
          content: `Subject: ${input.subject}\nGrade level: ${input.gradeLevel}\nProblem: ${input.prompt}`,
        },
      ],
      RUBRIC_SCHEMA,
    );
    const parsed = parseJson(raw);
    const list = Array.isArray(parsed?.criteria) ? parsed.criteria : [];
    if (list.length === 0) throw new RetryableGraderError("model returned no rubric criteria");

    return list.slice(0, 6).map((c: any, i: number) => ({
      id: `c${i + 1}`,
      criterion: String(c.criterion ?? `Criterion ${i + 1}`).slice(0, 200),
      points: Math.max(0, Math.min(10, Number(c.points) || 1)),
      full: c.full ? String(c.full).slice(0, 400) : undefined,
      partial: c.partial ? String(c.partial).slice(0, 400) : undefined,
      none: c.none ? String(c.none).slice(0, 400) : undefined,
    }));
  }

  async grade(req: GradeRequest): Promise<GradeResult> {
    const model = this.opts.gradeModel ?? cfg().gradeModel;
    const { content: raw, costUsd } = await callGateway(
      model,
      buildGradeMessages(req, this.opts.gradeSystem ?? GRADE_SYSTEM),
      this.opts.transcribe === false ? GRADE_SCHEMA_V0 : req.corrections?.length ? GRADE_SCHEMA_LEARN : GRADE_SCHEMA,
      // Room for the transcription and for models that reason before replying;
      // only tokens actually generated are billed.
      this.opts.maxTokens ?? 2500,
    );
    const parsed = parseJson(raw);

    const byId = new Map(req.rubric.map((c) => [c.id, c]));
    const criteria = (Array.isArray(parsed?.criteria) ? parsed.criteria : [])
      .filter((c: any) => byId.has(String(c?.id)))
      .map((c: any) => {
        const def = byId.get(String(c.id))!;
        // Clamp: a model that hands out 12 of 5 points would silently corrupt
        // every downstream average, so we never trust its arithmetic.
        const awarded = Math.max(0, Math.min(def.points, Number(c.awarded) || 0));
        return { id: def.id, awarded, note: String(c.note ?? "").slice(0, 500) };
      });

    // Any criterion the model skipped is scored 0 rather than dropped, so the
    // denominator always matches the rubric the teacher approved.
    for (const def of req.rubric) {
      if (!criteria.some((c: CriterionAwardLike) => c.id === def.id)) {
        criteria.push({ id: def.id, awarded: 0, note: "Not addressed in the work shown." });
      }
    }

    const maxScore = req.rubric.reduce((s, c) => s + c.points, 0);
    const score = criteria.reduce((s: number, c: CriterionAwardLike) => s + c.awarded, 0);

    // Which correction the grader followed, as an index into req.corrections.
    // Anything out of range (or no corrections at all) means none.
    const n = Number(parsed?.applied_correction);
    const appliedCorrection =
      req.corrections?.length && Number.isInteger(n) && n >= 1 && n <= req.corrections.length ? n - 1 : undefined;

    // The model decides *whether* a correction applies; the arithmetic of
    // following it is ours. Measured: the model names the right correction and
    // then lands on its own habitual total about a third of the time.
    let finalCriteria: CriterionAwardLike[] = criteria;
    if (appliedCorrection !== undefined) {
      const c = req.corrections![appliedCorrection];
      finalCriteria = followCorrection(criteria, req.rubric, targetScore(c.teacherScore, c.maxScore, maxScore));
    }
    const finalScore = finalCriteria.reduce((s: number, c: CriterionAwardLike) => s + c.awarded, 0);

    return {
      score: finalScore,
      maxScore,
      appliedCorrection,
      correctionCheck: req.corrections?.length && parsed?.correction_check ? String(parsed.correction_check).slice(0, 600) : undefined,
      summary: String(parsed?.summary ?? "").slice(0, 1000),
      transcription: parsed?.transcription ? String(parsed.transcription).slice(0, 2000) : undefined,
      criteria: finalCriteria,
      model,
      mode: "real",
      costUsd,
    };
  }
}

/** The teacher's total as a share of their maximum, on this rubric's scale, to the half point. */
export function targetScore(teacherScore: number, teacherMax: number, max: number): number {
  if (!(teacherMax > 0)) return 0;
  const t = Math.round(((teacherScore / teacherMax) * max) * 2) / 2;
  return Math.max(0, Math.min(max, t));
}

/**
 * Move a grade's criteria to a target total, the way a teacher's rule moves it.
 *
 * Marks come off first where the grader had already taken some off -- that
 * is where it saw the thing the teacher is stricter about -- and then from the
 * last criteria (rubrics run method -> answer, and a stricter rule usually
 * bites on the answer end). Marks go on to the first criteria first (a more
 * generous rule usually credits method). Each criterion stays within its own points, and an
 * adjusted note says so, so the student never sees a note that contradicts
 * the number next to it.
 */
export function followCorrection(
  criteria: CriterionAwardLike[],
  rubric: RubricCriterion[],
  target: number,
  by: "learned" | "teacher" = "learned",
): CriterionAwardLike[] {
  const out = rubric.map((def) => ({ ...(criteria.find((c) => c.id === def.id) ?? { id: def.id, awarded: 0, note: "" }) }));
  let diff = target - out.reduce((s, c) => s + c.awarded, 0);
  const idx = [...out.keys()];
  // Taking marks off: first where the grader already took some off (that is
  // where it saw the problem the teacher is stricter about), then from the end.
  // Adding marks: from the start.
  const docked = idx.filter((i) => out[i].awarded < rubric[i].points).reverse();
  const order = diff < 0 ? [...docked, ...idx.reverse().filter((i) => !docked.includes(i))] : idx;
  for (const i of order) {
    if (Math.abs(diff) < 1e-9) break;
    const cap = rubric[i].points;
    const before = out[i].awarded;
    const after = diff < 0 ? Math.max(0, before + diff) : Math.min(cap, before + diff);
    if (after !== before) {
      diff -= after - before;
      out[i].awarded = after;
      // The model's note was written for its own number; a note that says
      // "half points" beside 0/3 would contradict the mark, so it is replaced.
      // Never the teacher's reason itself: it may be about another student.
      out[i].note = noteFor(by, after < before, after, cap);
    }
  }
  return out;
}

function noteFor(by: "learned" | "teacher", lower: boolean, awarded: number, points: number): string {
  const of = `${Math.round(awarded * 100) / 100} of ${points}`;
  if (by === "teacher") return `Your teacher marked this part: ${of}.`;
  return lower
    ? `Your teacher marks this kind of answer more strictly, so this part earns ${of}.`
    : `Your teacher gives credit for this kind of answer, so this part earns ${of}.`;
}

type CriterionAwardLike = { id: string; awarded: number; note: string };

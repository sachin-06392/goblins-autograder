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

// The base schema plus a written check of the facts before any marks (v3).
const GRADE_SCHEMA_CHECK: JsonSchema = {
  name: "grade",
  schema: {
    type: "object",
    properties: {
      transcription: { type: "string" },
      answer_check: { type: "string" },
      criteria: (GRADE_SCHEMA.schema.properties as any).criteria,
      summary: { type: "string" },
    },
    required: ["transcription", "answer_check", "criteria", "summary"],
    additionalProperties: false,
  },
};

// Used only when the teacher has made corrections, for a second call made
// alongside the grade: it reads the work and decides which correction (if any)
// is about the same kind of answer, and nothing else. The marks come from the
// ordinary grading call, which never sees the corrections -- so an answer no
// correction is about gets exactly the grade it would have had anyway. (Measured:
// with the corrections in the same call, unrelated answers drifted, e.g. work
// that stopped partway scored 6-7 instead of 4-5.) When a correction applies,
// code sets the teacher's total. Making the match an explicit, written decision
// is what stops one rule leaking into unrelated work, and tells the teacher
// which of their corrections each grade followed.
const GRADE_SCHEMA_MATCH: JsonSchema = {
  name: "match",
  schema: {
    type: "object",
    properties: {
      transcription: { type: "string" },
      answer_check: { type: "string" },
      correction_check: { type: "string" },
      applied_correction: { type: "integer" },
    },
    required: ["transcription", "answer_check", "correction_check", "applied_correction"],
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

export const GRADE_SYSTEM_V3 = `You grade one piece of a child's handwritten maths work against a rubric.

STEP 1 - READ. Before judging anything, write in "transcription" exactly what is
written in the image, line by line, as the child wrote it, mistakes included.
Mark crossed-out lines as [crossed out]. If there is no writing, or only marks
that are not an attempt (a doodle, "idk", "?"), write "NO ATTEMPT".
Transcribe what is there, not what should be there: never fill in steps or
numbers from the problem, the answer key or the rubric.

STEP 2 - CHECK. In "answer_check", write the facts the marks depend on, in a few
short sentences, from the transcription only (ignore crossed-out lines):
- Working shown: yes or no. A lone number or a lone answer is not working,
  even when it is a correct value from partway through the problem.
- Each calculation written: right or wrong. Work it out yourself before calling
  it wrong, and before calling it right.
- Method: is the child's route a valid way to solve the problem, even if it is
  not the rubric's (counting on, splitting into easy parts, working backwards,
  a unit rate)? Follow it through before deciding. Then, for each step, the
  operation THAT route needs there and the one the child used. Name any step
  that uses the wrong operation for the child's own route.
- Finished: does the work reach a final answer, or stop partway?
- Final answer: the student's, the answer key's, and whether they match
  (equivalent forms match: 3/4 and 0.75, $7 and 7 dollars). Then: is the
  final answer the result the working reached? If the working reached the
  right value and the final line says something else, that is a copying slip.
- Limits: end with the limits on marks that these facts trigger under the
  rules below, e.g. "Limits: wrong operation, so accuracy at most 1" or
  "Limits: no working, so method and accuracy 0" or "Limits: none".
  Then keep to them in step 3.

STEP 3 - GRADE. Award each criterion from the transcription and those facts.
If the transcription is NO ATTEMPT, every criterion gets 0.

How teachers mark children's work, and how you must too:
- Credit only what is written. Never award method or accuracy marks for steps
  you imagine behind a lone number, however likely they seem.
- Any valid method earns full method credit, even if it is not the one in the
  rubric or answer key (repeated addition, working backwards, splitting a
  number into easy parts, guess-and-check that is verified, reasoning in words).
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
- No working shown: every method and accuracy criterion gets 0, whatever the
  number is. Only a final-answer criterion can earn marks, and only for the
  correct final answer. So a wrong or unfinished lone number earns 0.
- Stopping partway: credit the correct steps that are shown, for method and
  accuracy; no final-answer marks unless a final answer is given. A method
  that is only named or set up (a formula, "start at -4, go up 11") with
  nothing worked out earns at most half the method marks and no accuracy marks.
- A wrong operation (e.g. adding where the problem needs multiplying) earns no
  method credit for that step, even when other steps are right. And if any
  step uses the wrong operation, the accuracy criterion earns at most 1 point
  in total, however correct the arithmetic is.
- Never deduct for handwriting, neatness, spelling, missing units, or a missing
  "$", unless a criterion explicitly requires it.
- Never exceed a criterion's "points". Half points are allowed.

Tone: you are writing to a child. Name what they did right before what went
wrong, be specific, and never be sarcastic or discouraging. If there was no
attempt, say kindly that you could not see any working. Never mention the
checks or the rubric's wording in the notes.

Reply with JSON only, in exactly this shape:
{
  "transcription": "<what is written, line by line, or NO ATTEMPT>",
  "answer_check": "<the facts from step 2>",
  "criteria": [{ "id": "<rubric id>", "awarded": <number>, "note": "<one sentence, addressed to the student>" }],
  "summary": "<two sentences for the student: what went well, what to try next>"
}`;

// Instructions for the correction matcher (see GRADE_SCHEMA_MATCH). Deliberately
// NOT the grading instructions: those carry the default marking conventions
// (e.g. "a copying slip keeps its method marks"), and shown them the matcher
// read the teacher's rule through them and decided a copying slip was not "a
// wrong final answer". A teacher's rule exists to override those conventions.
export const MATCH_SYSTEM = `You decide whether any of a teacher's marking rules applies to one child's
handwritten maths answer. You do not grade it.

STEP 1 - READ. In "transcription", write exactly what is written in the image,
line by line, mistakes included. Mark crossed-out lines as [crossed out]. If
there is no attempt, write "NO ATTEMPT". Never fill in steps or numbers from
the problem or the answer key.

STEP 2 - FACTS. In "answer_check", from the transcription only (ignore
crossed-out lines): is working shown (a lone number is not working); is each
calculation right (work it out yourself); does any step use the wrong
operation; does the work reach a final answer or stop partway; the child's
final answer, the answer key's, and whether they match; and whether the final
answer is the value the working reached.

STEP 3 - MATCH. Follow the instructions under THIS TEACHER'S CORRECTIONS.
Teachers' rules often differ from usual marking conventions on purpose (for
example, giving no marks for a final answer copied down wrongly even though
the working was right): never answer no because a convention would treat the
case differently, or because the problem or numbers differ.

Reply with JSON only.`;

// Production grading instructions: v3 (2026-12-17). Earlier versions are kept
// verbatim in scripts/accuracy/prompts.ts, with their measured results.
export const GRADE_SYSTEM = GRADE_SYSTEM_V3;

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
/** How many independent correction matches to take a majority of (MATCH_VOTES, default 3). */
function matchVotes(): number {
  return Math.max(1, Math.min(5, Number(process.env.MATCH_VOTES ?? 3) || 3));
}

/**
 * The answer most votes agree on, if a strict majority do; otherwise 0 ("no
 * correction"). With three votes, a correction applies only when at least two
 * independent matches chose it.
 */
export function majorityVote(votes: number[]): number {
  const counts = new Map<number, number>();
  for (const v of votes) counts.set(v, (counts.get(v) ?? 0) + 1);
  for (const [v, c] of counts) if (c * 2 > votes.length) return v;
  return 0;
}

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
      `  The corrected answer read: "${oneLine(c.transcription, 300)}"\n` +
      `  It was given ${fmt(c.modelScore)}/${fmt(c.maxScore)}${crit}. ${direction}\n` +
      `  Teacher's reason: ${c.reason?.trim() ? `"${oneLine(c.reason, 300)}"` : "(none given)"}`
    );
  });
  return (
    `THIS TEACHER'S CORRECTIONS:\n` +
    `The teacher re-marked some answers in this class. Applying a correction means giving this answer the\n` +
    `same mark the teacher gave the corrected one. Fill in:\n` +
    `- "correction_check": first name the kind of answer in front of you in a few words (what is right, what\n` +
    `  is wrong, what is missing). Then test EVERY correction, one line each:\n` +
    `  "Correction N: <the corrected answer's kind, in a few words> -- would the teacher give this answer the\n` +
    `  same mark? yes/no, because ...".\n` +
    `  Yes when this answer has the same strengths and the same kind of mistake as the corrected answer,\n` +
    `  judged by the teacher's reason: the details may all differ (another problem, another topic, other\n` +
    `  numbers, more or fewer steps, a different digit miscopied, a different wrong operation). No when it is\n` +
    `  a different kind of\n` +
    `  answer, even if the reason's words could be stretched to cover it (a slip in the working is not the\n` +
    `  same as a correct result copied down wrongly; an unfinished answer is not a finished one). Base it on\n` +
    `  the facts in "answer_check".\n` +
    `- "applied_correction": the number of the first correction you answered yes to, or 0 if none.\n\n` +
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
  /**
   * Whether the grader writes "answer_check" before awarding marks (prompt v3,
   * production). Default true; the accuracy harness turns it off to reproduce
   * v0-v2.
   */
  answerCheck?: boolean;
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
    const system = this.opts.gradeSystem ?? GRADE_SYSTEM;
    const learning = Boolean(req.corrections?.length) && this.opts.transcribe !== false;
    const schema =
      this.opts.transcribe === false ? GRADE_SCHEMA_V0 : this.opts.answerCheck !== false ? GRADE_SCHEMA_CHECK : GRADE_SCHEMA;
    // The grade never sees the corrections; the match call (in parallel, so no
    // slower) sees nothing else. See GRADE_SCHEMA_MATCH.
    const [graded, matched] = await Promise.all([
      callGateway(
        model,
        buildGradeMessages(learning ? { ...req, corrections: undefined } : req, system),
        schema,
        // Room for the transcription and for models that reason before replying;
        // only tokens actually generated are billed.
        this.opts.maxTokens ?? 2500,
      ),
      // Several independent matches, decided by majority: one match call slips
      // now and then in either direction (measured on the dev split), and
      // the slips rarely coincide.
      learning
        ? Promise.all(
            Array.from({ length: matchVotes() }, () =>
              callGateway(model, buildGradeMessages(req, MATCH_SYSTEM), GRADE_SCHEMA_MATCH, 1200),
            ),
          )
        : Promise.resolve([]),
    ]);
    const parsed = parseJson(graded.content);
    const votes = matched.map((m) => parseJson(m.content));
    const winner = majorityVote(
      votes.map((v) => {
        const n = Number(v?.applied_correction);
        return Number.isInteger(n) && n >= 1 && n <= (req.corrections?.length ?? 0) ? n : 0;
      }),
    );
    const match = votes.length ? (votes.find((v) => Number(v?.applied_correction) === winner) ?? votes[0]) : null;
    const costs = [graded.costUsd, ...matched.map((m) => m.costUsd)];
    const costUsd = costs.every((c) => c === undefined) ? undefined : costs.reduce<number>((a, c) => a + (c ?? 0), 0);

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
    const n = votes.length ? winner : NaN;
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
      correctionCheck: match?.correction_check ? String(match.correction_check).slice(0, 600) : undefined,
      answerCheck: parsed?.answer_check ? String(parsed.answer_check).slice(0, 1000) : undefined,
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

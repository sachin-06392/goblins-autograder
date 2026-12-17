import {
  Grader,
  GradeRequest,
  GradeResult,
  PermanentGraderError,
  RetryableGraderError,
  RubricCriterion,
} from "./types";

// Configuration is read at call time, not import time. On Vercel that makes no
// difference; in tests it lets one process point the grader at a local stand-in
// for the gateway and change the timeout per case.
const cfg = () => ({
  url: process.env.AI_GATEWAY_URL ?? "https://ai-gateway.vercel.sh/v1/chat/completions",
  // Default to a cheap vision-capable model. The whole premise of the feature is
  // that grading has to be affordable at class scale, so the *default* is the
  // cheap model and the expensive one is opt-in, not the other way round.
  gradeModel: process.env.GRADE_MODEL ?? "openai/gpt-4o-mini",
  rubricModel: process.env.RUBRIC_MODEL ?? "openai/gpt-4o-mini",
  // Deliberately well inside the end-to-end budget (p99 45s). A timeout equal to
  // the budget means one hung call *is* a budget breach; at 20s a hung call can
  // time out, back off and be retried and the student still sees a score in
  // time. Load test D1 is what exposed the original 45s default.
  timeoutMs: Number(process.env.GRADE_TIMEOUT_MS ?? 20_000),
});

type ChatMessage = {
  role: "system" | "user";
  content: string | Array<Record<string, unknown>>;
};

type JsonSchema = { name: string; schema: Record<string, unknown> };

async function callGateway(
  model: string,
  messages: ChatMessage[],
  schema: JsonSchema,
  maxTokens = 900,
): Promise<string> {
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
  return content;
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
    properties: {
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
    required: ["criteria", "summary"],
    additionalProperties: false,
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

const GRADE_SYSTEM = `You grade a single piece of handwritten student work against a rubric.

You are grading children. Be accurate but generous in tone: name what they did
right before what they got wrong, and never be sarcastic or discouraging.

Rules:
- Award points per rubric criterion. Never exceed a criterion's "points".
- Partial credit is expected. Correct method with an arithmetic slip should
  score most of the method criteria.
- If the image is blank, unreadable, or clearly not an attempt at the problem,
  award 0 and say plainly that you could not read any work.
- Judge the work shown, not handwriting neatness, unless a criterion says so.

Reply with JSON only, in exactly this shape:
{
  "criteria": [{ "id": "<rubric id>", "awarded": <number>, "note": "<one sentence, addressed to the student>" }],
  "summary": "<two sentences for the student: what went well, what to try next>"
}`;

function buildGradeMessages(req: GradeRequest): ChatMessage[] {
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
    `The student's handwritten work is attached as an image.`;

  const content: Array<Record<string, unknown>> = [{ type: "text", text: textBlock }];
  if (req.imageDataUrl) {
    content.push({ type: "image_url", image_url: { url: req.imageDataUrl } });
  }

  return [
    { role: "system", content: GRADE_SYSTEM },
    { role: "user", content },
  ];
}

const RUBRIC_SYSTEM = `You write grading rubrics for K-12 work.

Produce 2-4 criteria that a non-expert could apply consistently, covering method
and final answer separately so partial credit is possible. Point values should be
small whole numbers summing to 10 or less.

Reply with JSON only:
{ "criteria": [{ "criterion": "<short name>", "points": <int>, "full": "<what earns full credit>", "partial": "<what earns partial>", "none": "<what earns none>" }] }`;

export class RealGrader implements Grader {
  readonly mode = "real" as const;

  async generateRubric(input: {
    prompt: string;
    subject: string;
    gradeLevel: string;
  }): Promise<RubricCriterion[]> {
    const raw = await callGateway(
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
    const model = cfg().gradeModel;
    const raw = await callGateway(model, buildGradeMessages(req), GRADE_SCHEMA);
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

    return {
      score,
      maxScore,
      summary: String(parsed?.summary ?? "").slice(0, 1000),
      criteria,
      model,
      mode: "real",
    };
  }
}

type CriterionAwardLike = { id: string; awarded: number; note: string };

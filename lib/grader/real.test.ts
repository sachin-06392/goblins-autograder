/**
 * Contract tests for the real grader.
 *
 * These run the real client against an in-process stand-in for the Vercel AI
 * Gateway. They do NOT prove the gateway behaves this way -- only a live call
 * does that (`npm run calibrate`). What they prove is everything on our side of
 * the wire: that we send the documented request shape, that we never trust the
 * model's arithmetic, and that each kind of failure lands in the right bucket
 * (retry vs. give up), which is what decides whether a bad afternoon upstream
 * becomes a retry storm.
 *
 *   npm run test:unit
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { RealGrader } from "./real";
import { PermanentGraderError, RetryableGraderError, type GradeRequest } from "./types";

type Reply = { status?: number; content?: string; raw?: string; delayMs?: number };
let next: Reply = {};
let lastRequest: { headers: http.IncomingHttpHeaders; body: any } | null = null;
let server: http.Server;

const completion = (content: string) =>
  JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });

before(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      lastRequest = { headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString() || "{}") };
      const r = next;
      setTimeout(() => {
        res.writeHead(r.status ?? 200, { "content-type": "application/json" });
        res.end(r.raw ?? ((r.status ?? 200) >= 400 ? JSON.stringify({ error: { message: "nope" } }) : completion(r.content ?? "{}")));
      }, r.delayMs ?? 0);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  process.env.AI_GATEWAY_URL = `http://127.0.0.1:${port}/v1/chat/completions`;
  process.env.AI_GATEWAY_API_KEY = "vck_test_key";
  process.env.GRADE_MODEL = "openai/gpt-4o-mini";
  process.env.GRADE_TIMEOUT_MS = "2000";
});

after(() => {
  server.closeAllConnections?.();
  server.close();
});

const req: GradeRequest = {
  prompt: "A baker has 3 trays of 12 buns and sells 19. How many are left?",
  answerKey: "17",
  rubric: [
    { id: "c1", criterion: "Method", points: 4, full: "multiplies then subtracts" },
    { id: "c2", criterion: "Answer", points: 3 },
    { id: "c3", criterion: "Working shown", points: 3 },
  ],
  imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
  workText: "I timesed first",
};

const grader = new RealGrader();

test("sends the request shape the gateway documents", async () => {
  next = { content: JSON.stringify({ criteria: [], summary: "ok" }) };
  await grader.grade(req);
  const { headers, body } = lastRequest!;

  assert.equal(headers.authorization, "Bearer vck_test_key");
  assert.equal(body.model, "openai/gpt-4o-mini");
  assert.equal(body.stream, false);

  // Structured output: json_schema, strict, with a named schema.
  assert.equal(body.response_format.type, "json_schema");
  assert.equal(body.response_format.json_schema.name, "grade");
  assert.equal(body.response_format.json_schema.strict, true);
  assert.equal(body.response_format.json_schema.schema.additionalProperties, false);

  // Read before judging: "transcription" is the first, required field, so the
  // model writes down what it sees before awarding anything. Without it, models
  // were measured awarding full marks to blank boards (docs/ACCURACY.md).
  const schema = body.response_format.json_schema.schema;
  assert.equal(Object.keys(schema.properties)[0], "transcription");
  assert.ok(schema.required.includes("transcription"));

  // The image travels as an image_url part carrying the data URL.
  const user = body.messages.find((m: any) => m.role === "user");
  const image = user.content.find((p: any) => p.type === "image_url");
  assert.equal(image.image_url.url, req.imageDataUrl);

  // The prompt carries the rubric with ids and maxima, and the answer key.
  const text = user.content.find((p: any) => p.type === "text").text;
  for (const c of req.rubric) assert.ok(text.includes(`id=${c.id}`) && text.includes(`max ${c.points} pts`));
  assert.ok(text.includes("ANSWER KEY"));
  assert.ok(text.includes("I timesed first"));
});

test("a submission with no image sends no image part", async () => {
  next = { content: JSON.stringify({ criteria: [], summary: "ok" }) };
  await grader.grade({ ...req, imageDataUrl: null });
  const user = lastRequest!.body.messages.find((m: any) => m.role === "user");
  assert.equal(user.content.filter((p: any) => p.type === "image_url").length, 0);
});

test("never trusts the model's arithmetic", async () => {
  next = {
    content: JSON.stringify({
      criteria: [
        { id: "c1", awarded: 99, note: "way too generous" }, // over the maximum
        { id: "c2", awarded: -5, note: "negative" }, // below zero
        { id: "zz", awarded: 3, note: "not in the rubric" }, // invented criterion
        // c3 omitted entirely
      ],
      summary: "Nice work.",
    }),
  };
  const r = await grader.grade(req);
  const got = Object.fromEntries(r.criteria.map((c) => [c.id, c.awarded]));

  assert.deepEqual(got, { c1: 4, c2: 0, c3: 0 }, "clamped to rubric, unknown dropped, missing scored 0");
  assert.equal(r.score, 4);
  assert.equal(r.maxScore, 10, "denominator always matches the teacher's rubric");
  assert.equal(r.mode, "real");
});

test("transient upstream failures are retryable", async () => {
  for (const status of [408, 429, 500, 502, 503]) {
    next = { status };
    await assert.rejects(grader.grade(req), (e: any) => e instanceof RetryableGraderError && e.status === status, `HTTP ${status}`);
  }
});

test("failures that retrying cannot fix are permanent", async () => {
  // 402 is the gateway's "budget exhausted" -- hammering it helps nobody.
  for (const status of [400, 401, 402, 403, 404]) {
    next = { status };
    await assert.rejects(grader.grade(req), (e: any) => e instanceof PermanentGraderError && e.status === status, `HTTP ${status}`);
  }
});

test("unparseable or empty output is retryable, not a crash", async () => {
  next = { content: "Sure! Here is the grade: 7/10" };
  await assert.rejects(grader.grade(req), RetryableGraderError);
  next = { raw: JSON.stringify({ choices: [{ message: { content: "" } }] }) };
  await assert.rejects(grader.grade(req), RetryableGraderError);
  next = { raw: "<html>bad gateway</html>" };
  await assert.rejects(grader.grade(req), RetryableGraderError);
});

test("tolerates JSON wrapped in a code fence", async () => {
  next = { content: '```json\n{"criteria":[{"id":"c2","awarded":3,"note":"yes"}],"summary":"ok"}\n```' };
  const r = await grader.grade(req);
  assert.equal(r.score, 3);
});

test("a hung upstream times out and is retryable", async () => {
  process.env.GRADE_TIMEOUT_MS = "150";
  next = { delayMs: 1500, content: "{}" };
  const t0 = Date.now();
  await assert.rejects(grader.grade(req), RetryableGraderError);
  assert.ok(Date.now() - t0 < 1200, "did not wait for the slow response");
  process.env.GRADE_TIMEOUT_MS = "2000";
  await new Promise((r) => setTimeout(r, 1500)); // let the stand-in finish its delayed reply
});

test("a missing API key fails fast and permanently", async () => {
  const saved = process.env.AI_GATEWAY_API_KEY;
  delete process.env.AI_GATEWAY_API_KEY;
  await assert.rejects(grader.grade(req), PermanentGraderError);
  process.env.AI_GATEWAY_API_KEY = saved;
});

test("rubric generation normalises whatever the model returns", async () => {
  next = {
    content: JSON.stringify({
      criteria: [
        { criterion: "Sets up the sum", points: 4, full: "f", partial: "p", none: "n" },
        { criterion: "Gets the answer", points: 400, full: "f", partial: "p", none: "n" }, // absurd
        { criterion: "Shows steps", points: 0, full: "f", partial: "p", none: "n" }, // zero
      ],
    }),
  };
  const rubric = await grader.generateRubric({ prompt: "3/4 + 2/3", subject: "math", gradeLevel: "6" });
  assert.deepEqual(rubric.map((c) => c.id), ["c1", "c2", "c3"]);
  assert.equal(rubric[1].points, 10, "points capped");
  assert.ok(rubric.every((c) => c.points >= 1), "no zero-point criteria");
  assert.equal(lastRequest!.body.response_format.json_schema.name, "rubric");
});

test("an empty rubric from the model is an error, not an empty assignment", async () => {
  next = { content: JSON.stringify({ criteria: [] }) };
  await assert.rejects(grader.generateRubric({ prompt: "x", subject: "math", gradeLevel: "6" }), RetryableGraderError);
});

test("returns what the grader read, so a teacher can see it", async () => {
  next = {
    content: JSON.stringify({
      transcription: "3 x 12 = 36\n36 - 19 = 17",
      criteria: [{ id: "c1", awarded: 4, note: "good" }],
      summary: "ok",
    }),
  };
  const r = await grader.grade(req);
  assert.equal(r.transcription, "3 x 12 = 36\n36 - 19 = 17");
});

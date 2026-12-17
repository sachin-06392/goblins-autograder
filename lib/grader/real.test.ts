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
import { RealGrader, majorityVote } from "./real";
import { PermanentGraderError, RetryableGraderError, type GradeRequest } from "./types";

type Reply = { status?: number; content?: string; raw?: string; delayMs?: number };
let next: Reply = {};
let lastRequest: { headers: http.IncomingHttpHeaders; body: any } | null = null;
let requests: Array<{ headers: http.IncomingHttpHeaders; body: any }> = [];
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
      requests.push(lastRequest);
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

// ------------------------------------------------------------ teacher learning

const correction = {
  id: "sub-1",
  studentName: "Ava",
  position: 1,
  sameProblem: true,
  problemPrompt: req.prompt,
  transcription: "3 x 12 = 36\n36 - 19 = 17\n71 buns",
  modelScore: 8.5,
  modelCriteria: [
    { criterion: "Method", awarded: 4, points: 4 },
    { criterion: "Answer", awarded: 1.5, points: 3 },
    { criterion: "Working shown", awarded: 3, points: 3 },
  ],
  teacherScore: 7,
  maxScore: 10,
  reason: "A wrong final answer is wrong.",
};

test("with no corrections, the prompt and schema are exactly the measured ones", async () => {
  next = { content: JSON.stringify({ transcription: "x", criteria: [], summary: "ok" }) };
  await grader.grade({ ...req, corrections: [] });
  const { body } = lastRequest!;
  const text = body.messages[1].content[0].text;
  assert.ok(!text.includes("CORRECTIONS"));
  assert.ok(!("applied_correction" in body.response_format.json_schema.schema.properties));
});

test("the grader must write its checks before it awards any marks (v3)", async () => {
  next = { content: JSON.stringify({ transcription: "x", answer_check: "Working shown: no. Limits: no working, so method and accuracy 0", criteria: [], summary: "ok" }) };
  const result = await grader.grade(req);
  const { body } = lastRequest!;
  const props = Object.keys(body.response_format.json_schema.schema.properties);
  assert.deepEqual(props, ["transcription", "answer_check", "criteria", "summary"], "checks come after reading and before marks");
  assert.deepEqual(body.response_format.json_schema.schema.required, props);
  assert.ok(body.messages[0].content.includes("STEP 2 - CHECK"));
  assert.ok(body.messages[0].content.includes("Limits:"), "the check ends with the limits it triggers");
  assert.equal(result.answerCheck, "Working shown: no. Limits: no working, so method and accuracy 0", "kept for the teacher's view");
});

test("with corrections: the marks come from a call that never sees them, the match from a call that only matches", async () => {
  next = { content: JSON.stringify({ transcription: "x", answer_check: "y", correction_check: "none", applied_correction: 0, criteria: [], summary: "ok" }) };
  requests = [];
  await grader.grade({ ...req, corrections: [correction] });
  assert.equal(requests.length, 4, "the grade and three independent matches, made side by side");
  const isMatch = (r: any) => r.body.response_format.json_schema.name === "match";
  const grade = requests.find((r) => !isMatch(r))!;
  const match = requests.find(isMatch)!;
  assert.ok(!grade.body.messages[1].content[0].text.includes("CORRECTIONS"), "the grade is exactly the no-corrections grade");
  assert.ok(!("applied_correction" in grade.body.response_format.json_schema.schema.properties));
  assert.deepEqual(Object.keys(match.body.response_format.json_schema.schema.properties), [
    "transcription",
    "answer_check",
    "correction_check",
    "applied_correction",
  ]);
  assert.ok(!("criteria" in match.body.response_format.json_schema.schema.properties), "the matcher awards nothing");
});

test("a correction applies only when a majority of the matches choose it", () => {
  assert.equal(majorityVote([1, 1, 0]), 1);
  assert.equal(majorityVote([2, 0, 2]), 2);
  assert.equal(majorityVote([1, 0, 0]), 0, "one match alone is not enough");
  assert.equal(majorityVote([1, 2, 0]), 0, "no agreement means no correction");
  assert.equal(majorityVote([3]), 3);
  assert.equal(majorityVote([]), 0);
});

test("corrections reach the matcher's prompt, and it must name the one it follows", async () => {
  next = { content: JSON.stringify({ transcription: "x", answer_check: "y", correction_check: "none", applied_correction: 0, criteria: [], summary: "ok" }) };
  requests = [];
  await grader.grade({ ...req, corrections: [correction] });
  const { body } = requests.find((r) => r.body.response_format.json_schema.name === "match")!;
  const text = body.messages[1].content[0].text;
  assert.ok(text.includes("THIS TEACHER'S CORRECTIONS"));
  assert.ok(text.includes("3 x 12 = 36 | 36 - 19 = 17 | 71 buns"), "the corrected answer, flattened to one line");
  assert.ok(text.includes("It was given 8.5/10 (Method 4/4, Answer 1.5/3, Working shown 3/3). The teacher changed it to 7/10."));
  assert.ok(text.includes('"A wrong final answer is wrong."'));
  assert.ok(text.includes("would the teacher give this answer the\n  same mark?"), "the question is whether the same mark applies");
  assert.ok(!text.includes("Ava"), "the classmate's name never goes to the model");
});

test("a followed correction sets the total by code, not by the model", async () => {
  next = {
    content: JSON.stringify({
      transcription: "3 x 12 = 36 | 36 - 19 = 17 | 71",
      correction_check: "same kind as correction 1",
      applied_correction: 1,
      // The model names the correction, then lands on its habitual 8.5 anyway.
      criteria: [
        { id: "c1", awarded: 4, note: "good method" },
        { id: "c2", awarded: 1.5, note: "copied wrong" },
        { id: "c3", awarded: 3, note: "all shown" },
      ],
      summary: "ok",
    }),
  };
  const r = await grader.grade({ ...req, corrections: [correction] });
  assert.equal(r.score, 7, "the teacher's 7/10");
  assert.equal(r.appliedCorrection, 0);
  assert.equal(r.correctionCheck, "same kind as correction 1");
  assert.deepEqual(r.criteria.map((c) => c.awarded), [4, 0, 3], "marks come off where the grader already docked some");
  assert.equal(r.criteria[1].note, "Your teacher marks this kind of answer more strictly, so this part earns 0 of 3.", "no note that contradicts its number");
  assert.equal(r.criteria[0].note, "good method", "untouched criteria keep the grader's note");
});

test("an out-of-range or zero applied_correction means none was followed", async () => {
  for (const applied of [0, 2, -1]) {
    next = {
      content: JSON.stringify({ transcription: "x", correction_check: "", applied_correction: applied, criteria: [{ id: "c1", awarded: 4, note: "" }], summary: "" }),
    };
    const r = await grader.grade({ ...req, corrections: [correction] });
    assert.equal(r.appliedCorrection, undefined, `applied_correction=${applied}`);
    assert.equal(r.score, 4);
  }
});

test("followCorrection: removes from the end, adds from the start, never past a criterion's points", async () => {
  const { followCorrection, targetScore } = await import("./real");
  const rubric = req.rubric;
  const base = [
    { id: "c1", awarded: 4, note: "" },
    { id: "c2", awarded: 2, note: "" },
    { id: "c3", awarded: 1, note: "" },
  ];
  assert.deepEqual(followCorrection(base, rubric, 4).map((c) => c.awarded), [4, 0, 0], "docked criteria first, last first");
  assert.deepEqual(
    followCorrection([{ id: "c1", awarded: 4, note: "" }, { id: "c2", awarded: 3, note: "" }, { id: "c3", awarded: 3, note: "" }], rubric, 8).map((c) => c.awarded),
    [4, 3, 1],
    "nothing docked: from the end",
  );
  assert.deepEqual(followCorrection([{ id: "c3", awarded: 3, note: "" }], rubric, 6).map((c) => c.awarded), [3, 0, 3]);
  assert.deepEqual(followCorrection(base, rubric, 99).map((c) => c.awarded), [4, 3, 3], "capped at the rubric");
  assert.deepEqual(followCorrection(base, rubric, 7).map((c) => c.note), ["", "", ""], "nothing changed, no note");
  assert.equal(targetScore(7, 10, 5), 3.5, "scaled to this rubric");
  assert.equal(targetScore(2, 3, 10), 6.5, "to the half point");
  assert.equal(targetScore(5, 0, 10), 0);
});

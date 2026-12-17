/**
 * Tests for the mock grader.
 *
 * The mock is load-bearing: every ship/no-ship number comes out of a run driven
 * by it. If it silently stops matching the measured profile, or stops injecting
 * failures, the load test goes green for the wrong reason -- which is worse than
 * having no load test at all. Hence these.
 *
 *   npm run test:unit
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PROFILE, MockGrader, sampleLatency } from "./mock";
import type { GradeRequest, RubricCriterion } from "./types";

const rubric: RubricCriterion[] = [
  { id: "c1", criterion: "Shows a correct method", points: 5 },
  { id: "c2", criterion: "Reaches the correct answer", points: 5 },
];

const req: GradeRequest = {
  prompt: "A baker has 3 trays of 12 buns and sells 19. How many are left?",
  rubric,
  imageDataUrl: "data:image/png;base64,AAAA",
  answerKey: null,
  workText: null,
};

const pctl = (sorted: number[], q: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];

/**
 * A profile with no latency and no failures.
 *
 * Behavioural tests (scoring, clamping, determinism) use this deliberately: run
 * against DEFAULT_PROFILE they would take ~3s per grade and would randomly throw
 * an injected 429, which tests the wrong thing and makes them flaky. Latency and
 * failure injection get their own tests below, where they are the subject.
 */
const calm = {
  ...DEFAULT_PROFILE,
  label: "calm",
  percentiles: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  transientFailureRate: 0,
  timeoutRate: 0,
  malformedRate: 0,
};

test("sampled latency reproduces the profile it was given", () => {
  const draws = Array.from({ length: 20_000 }, () => sampleLatency(DEFAULT_PROFILE)).sort(
    (a, b) => a - b,
  );
  const P = DEFAULT_PROFILE.percentiles;
  for (const [q, expected] of [
    [0.1, P[1]],
    [0.5, P[5]],
    [0.9, P[9]],
  ] as const) {
    const got = pctl(draws, q);
    assert.ok(
      Math.abs(got - expected) <= expected * 0.15,
      `p${q * 100}: sampled ${got} drifted from profile ${expected}`,
    );
  }
});

test("sampled latency stays inside the profile's bounds", () => {
  const P = DEFAULT_PROFILE.percentiles;
  for (let i = 0; i < 5_000; i++) {
    const x = sampleLatency(DEFAULT_PROFILE);
    assert.ok(x >= P[0] && x <= P[10], `sample ${x} outside [${P[0]}, ${P[10]}]`);
  }
});

test("a grade never exceeds the rubric", async () => {
  const g = new MockGrader(calm);
  const r = await g.grade(req);
  assert.equal(r.maxScore, 10);
  assert.ok(r.score <= r.maxScore);
  assert.equal(r.criteria.length, rubric.length);
  for (const c of r.criteria) {
    const def = rubric.find((x) => x.id === c.id);
    assert.ok(def, `unknown criterion ${c.id}`);
    assert.ok(c.awarded >= 0 && c.awarded <= def!.points, `criterion ${c.id} over-awarded`);
  }
});

test("grading is deterministic, so re-runs stay comparable", async () => {
  const g = new MockGrader(calm);
  const a = await g.grade(req);
  const b = await g.grade(req);
  assert.equal(a.score, b.score);
  assert.deepEqual(
    a.criteria.map((c) => c.awarded),
    b.criteria.map((c) => c.awarded),
  );
});

test("different work gets different scores", async () => {
  // A class whose every score is identical would make the teacher report look
  // plausible but meaningless, and would hide real regressions in the UI.
  const g = new MockGrader(calm);
  const scores = new Set<number>();
  for (let i = 0; i < 40; i++) {
    const r = await g.grade({ ...req, workText: `attempt ${i}` });
    scores.add(r.score);
  }
  assert.ok(scores.size > 3, `only ${scores.size} distinct scores across 40 submissions`);
});

test("failures are injected at roughly the configured rate", async () => {
  const hostile = new MockGrader({
    ...DEFAULT_PROFILE,
    label: "hostile",
    percentiles: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    transientFailureRate: 0.3,
    timeoutRate: 0,
    malformedRate: 0.1,
  });

  const n = 600;
  let failed = 0;
  for (let i = 0; i < n; i++) {
    try {
      await hostile.grade(req);
    } catch {
      failed++;
    }
  }
  const rate = failed / n;
  // Configured 0.4; allow a generous band so this is not a flaky test.
  assert.ok(rate > 0.3 && rate < 0.5, `failure rate ${rate.toFixed(3)} outside [0.30, 0.50]`);
});

test("a profile with no failures configured never throws", async () => {
  const g = new MockGrader(calm);
  for (let i = 0; i < 200; i++) {
    await g.grade({ ...req, workText: `n${i}` });
  }
});

test("the default profile does inject failures (the mock is not toothless)", async () => {
  // Guards the opposite mistake from the test above: if someone zeroes the
  // default rates, every load test goes green and we would never know the
  // retry path was untested.
  const rates =
    DEFAULT_PROFILE.transientFailureRate +
    DEFAULT_PROFILE.timeoutRate +
    DEFAULT_PROFILE.malformedRate;
  assert.ok(rates > 0, "default profile injects no failures at all");

  // Same transient/malformed rates, but no latency and no simulated timeouts --
  // a timeout deliberately burns the full GRADE_TIMEOUT_MS budget, which is the
  // right behaviour under load and the wrong behaviour in a unit test.
  const fast = new MockGrader({
    ...DEFAULT_PROFILE,
    percentiles: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    timeoutRate: 0,
  });
  let failed = 0;
  for (let i = 0; i < 600; i++) {
    try {
      await fast.grade({ ...req, workText: `n${i}` });
    } catch {
      failed++;
    }
  }
  assert.ok(failed > 0, "no failures injected across 600 grades at the default rates");
});

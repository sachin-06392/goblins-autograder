/**
 * Tests for the parts of the load harness that can be wrong *quietly*.
 *
 * A broken arrival model or a broken percentile does not throw -- it produces a
 * confident, plausible, wrong number, and then someone ships on it. These are
 * the checks that stop that.
 *
 *   node --test load/
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildSchedule, peakRate, quantile, stats, lognormal } from "./run.mjs";

const students = Array.from({ length: 30 }, (_, i) => ({ token: `t${i}` }));
const problemIds = Array.from({ length: 5 }, (_, i) => `p${i}`);

test("quantile interpolates and handles edges", () => {
  const s = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(quantile(s, 0), 1);
  assert.equal(quantile(s, 1), 10);
  assert.equal(quantile(s, 0.5), 6); // (10-1)*0.5 = 4.5 -> between 5 and 6
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([42], 0.95), 42);
});

test("stats reports a coherent ordering", () => {
  const st = stats([5, 1, 9, 3, 7]);
  assert.equal(st.n, 5);
  assert.equal(st.min, 1);
  assert.equal(st.max, 9);
  assert.ok(st.p50 <= st.p95 && st.p95 <= st.p99);
  assert.equal(st.mean, 5);
});

test("stats on an empty set does not invent numbers", () => {
  const st = stats([]);
  assert.equal(st.n, 0);
  assert.equal(st.p95, null);
  assert.equal(st.mean, null);
});

test("every student submits every problem, exactly once", () => {
  const arrivals = buildSchedule({ students, problemIds, shape: "testing-day", windowSec: 300 });
  assert.equal(arrivals.length, students.length * problemIds.length);
  const seen = new Set(arrivals.map((a) => `${a.studentIdx}:${a.problemIdx}`));
  assert.equal(seen.size, arrivals.length, "duplicate student/problem pair in schedule");
});

test("schedule is ordered in time", () => {
  const arrivals = buildSchedule({ students, problemIds, shape: "testing-day", windowSec: 300 });
  for (let i = 1; i < arrivals.length; i++) {
    assert.ok(arrivals[i].at >= arrivals[i - 1].at, "schedule not sorted by arrival time");
  }
});

test("a student's problems stay in order (no submitting Q3 before Q1)", () => {
  const arrivals = buildSchedule({ students, problemIds, shape: "testing-day", windowSec: 300 });
  const last = new Map();
  for (const a of arrivals) {
    const prev = last.get(a.studentIdx);
    if (prev !== undefined) {
      assert.ok(a.problemIdx > prev, `student ${a.studentIdx} submitted out of order`);
    }
    last.set(a.studentIdx, a.problemIdx);
  }
});

test("burst puts everything at t=0 -- the breaking-point probe", () => {
  const arrivals = buildSchedule({ students, problemIds, shape: "burst", windowSec: 300 });
  assert.ok(arrivals.every((a) => a.at === 0));
  assert.equal(peakRate(arrivals).peakPerBucket, arrivals.length);
});

test("testing-day produces a real spike, not a flat rate", () => {
  // The whole premise is that submissions arrive in spikes. If the model ever
  // flattens out, the test stops testing the thing the brief asks about.
  const arrivals = buildSchedule({ students, problemIds, shape: "testing-day", windowSec: 300 });
  const { peakPerBucket } = peakRate(arrivals, 10_000);
  const span = arrivals[arrivals.length - 1].at - arrivals[0].at;
  const buckets = Math.max(1, span / 10_000);
  const meanPerBucket = arrivals.length / buckets;
  assert.ok(
    peakPerBucket > meanPerBucket * 1.5,
    `peak ${peakPerBucket} is not meaningfully above mean ${meanPerBucket.toFixed(1)} -- arrivals look flat`,
  );
});

test("ramp spreads arrivals across the window", () => {
  const arrivals = buildSchedule({ students, problemIds, shape: "ramp", windowSec: 300 });
  const span = arrivals[arrivals.length - 1].at - arrivals[0].at;
  assert.ok(span > 60_000, `ramp span ${span}ms is too short to be a ramp`);
});

test("lognormal think time is positive and right-skewed", () => {
  const xs = Array.from({ length: 4000 }, () => lognormal(10_000));
  assert.ok(xs.every((x) => x >= 250), "think time went non-positive");
  const sorted = [...xs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  assert.ok(mean > median, "distribution is not right-skewed");
  // Median should land near the requested median.
  assert.ok(Math.abs(median - 10_000) < 1_500, `median ${median} drifted from 10000`);
});

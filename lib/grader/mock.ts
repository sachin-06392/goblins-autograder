import fs from "node:fs";
import path from "node:path";
import {
  Grader,
  GradeRequest,
  GradeResult,
  RetryableGraderError,
  RubricCriterion,
} from "./types";

/**
 * The mock grader exists to answer the question the brief actually asks:
 * "can we even test that without torching our model budget?"
 *
 * It is not a stub that returns instantly. It replays a *measured* latency
 * distribution and failure mix, so the pipeline under load behaves the way it
 * will in production -- same queue waits, same timeouts, same retry storms --
 * at zero model cost. The distribution comes from scripts/calibrate.ts, which
 * makes a small number of real calls (~20) and writes the percentiles to
 * db/latency-profile.json. Calibrate once, load-test forever.
 */

export type LatencyProfile = {
  label: string;
  measuredAt?: string;
  samples?: number;
  /** Latency in ms at p0, p10 ... p100. 11 entries, non-decreasing. */
  percentiles: number[];
  /** Fraction of calls that fail transiently (429 / 5xx / socket reset). */
  transientFailureRate: number;
  /** Fraction that exceed the client timeout entirely. */
  timeoutRate: number;
  /** Fraction that come back as unparseable output. */
  malformedRate: number;
  /**
   * What calibration actually saw, before the rates above were floored. A small
   * sample that sees no failures cannot show the rate is zero, so calibrate.ts
   * never lets a replayed rate drop below DEFAULT_PROFILE's.
   */
  observed?: { calls: number; transient: number; timeouts: number; malformed: number };
};

// Built-in default, used when no calibration has been run. These numbers are a
// conservative stand-in for a small vision model on a ~200KB whiteboard PNG;
// they are intentionally pessimistic so an uncalibrated test under-promises.
export const DEFAULT_PROFILE: LatencyProfile = {
  label: "default-uncalibrated",
  percentiles: [700, 1100, 1400, 1700, 2000, 2400, 2900, 3600, 4800, 7000, 20000],
  transientFailureRate: 0.02,
  timeoutRate: 0.005,
  malformedRate: 0.01,
};

let cached: LatencyProfile | null = null;

export function loadProfile(): LatencyProfile {
  if (cached) return cached;
  const explicit = process.env.LATENCY_PROFILE_PATH;
  const candidate = explicit ?? path.join(process.cwd(), "db", "latency-profile.json");
  try {
    if (fs.existsSync(candidate)) {
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as LatencyProfile;
      if (Array.isArray(parsed.percentiles) && parsed.percentiles.length === 11) {
        cached = parsed;
        return cached;
      }
    }
  } catch {
    // Fall through to the default rather than failing a load test on a bad file.
  }
  cached = DEFAULT_PROFILE;
  return cached;
}

/** Inverse-CDF sample: pick u in [0,1), interpolate between adjacent deciles. */
export function sampleLatency(profile: LatencyProfile, u = Math.random()): number {
  const p = profile.percentiles;
  const x = u * 10;
  const lo = Math.min(9, Math.floor(x));
  const frac = x - lo;
  return Math.round(p[lo] + (p[lo + 1] - p[lo]) * frac);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

// Deterministic pseudo-score so repeated runs produce stable reports. Derived
// from the submission content, not Math.random, so a re-run of the same load
// test yields the same grades and any score drift is a real regression.
function hashToUnit(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10_000) / 10_000;
}

const TIMEOUT_MS = Number(process.env.GRADE_TIMEOUT_MS ?? 20_000);

export class MockGrader implements Grader {
  readonly mode = "mock" as const;
  private profile: LatencyProfile;

  constructor(profile?: LatencyProfile) {
    this.profile = profile ?? loadProfile();
  }

  async generateRubric(input: {
    prompt: string;
    subject: string;
    gradeLevel: string;
  }): Promise<RubricCriterion[]> {
    await sleep(Math.min(1500, sampleLatency(this.profile) * 0.4));
    return [
      {
        id: "c1",
        criterion: "Sets up the problem correctly",
        points: 3,
        full: "Correct setup with the right operation and values.",
        partial: "Right idea, one value or operation wrong.",
        none: "No recognisable setup.",
      },
      {
        id: "c2",
        criterion: "Shows the steps of the work",
        points: 4,
        full: "Each step is visible and follows from the last.",
        partial: "Some steps shown but gaps in the reasoning.",
        none: "Answer only, no working.",
      },
      {
        id: "c3",
        criterion: "Reaches the correct final answer",
        points: 3,
        full: "Final answer correct and clearly marked.",
        partial: "Minor arithmetic slip from correct method.",
        none: "Final answer wrong or missing.",
      },
    ];
  }

  async grade(req: GradeRequest): Promise<GradeResult> {
    const latency = sampleLatency(this.profile);
    const roll = Math.random();
    const p = this.profile;

    // Order matters: a timeout is also a kind of transient failure, so it is
    // checked first and burns the full timeout budget before throwing -- which
    // is exactly what makes a retry storm expensive in production.
    if (roll < p.timeoutRate) {
      await sleep(TIMEOUT_MS);
      throw new RetryableGraderError("simulated upstream timeout");
    }
    if (roll < p.timeoutRate + p.transientFailureRate) {
      await sleep(Math.round(latency * 0.3));
      throw new RetryableGraderError("simulated 429 from upstream", 429);
    }
    if (roll < p.timeoutRate + p.transientFailureRate + p.malformedRate) {
      await sleep(latency);
      // Retryable, because that is how lib/grader/real.ts classifies the same
      // fault. The mock has to fail the way the real client fails, or the
      // failure-rate check in the load test is measuring a fiction.
      throw new RetryableGraderError("simulated unparseable model output");
    }

    await sleep(latency);

    const seed = hashToUnit(
      `${req.prompt}|${req.workText ?? ""}|${(req.imageDataUrl ?? "").slice(-64)}`,
    );
    const maxScore = req.rubric.reduce((s, c) => s + c.points, 0);

    const criteria = req.rubric.map((c, i) => {
      const u = hashToUnit(`${seed}:${c.id}:${i}`);
      // Skew towards partial/full credit, which is the realistic shape of a
      // class's score distribution and keeps report UIs honest.
      const frac = u < 0.15 ? 0 : u < 0.45 ? 0.5 : u < 0.8 ? 0.85 : 1;
      return {
        id: c.id,
        awarded: Math.round(c.points * frac * 2) / 2,
        note: "Simulated feedback (mock grader).",
      };
    });

    return {
      score: criteria.reduce((s, c) => s + c.awarded, 0),
      maxScore,
      summary: "Simulated feedback generated by the mock grader for load testing.",
      // The mock reads nothing; this placeholder lets corrections made in mock
      // mode flow through the learning path, so it is exercised end to end.
      transcription: "(simulated: the mock grader does not read the work)",
      criteria,
      model: `mock:${p.label}`,
      mode: "mock",
    };
  }
}

import { MockGrader } from "./mock";
import { RealGrader } from "./real";
import { Grader, GraderMode } from "./types";

export * from "./types";

/**
 * One switch decides whether a deployment spends money.
 *
 * GRADER_MODE=real  -> live model calls through the Vercel AI Gateway
 * GRADER_MODE=mock  -> replays a measured latency/failure distribution, free
 *
 * Everything downstream of this function -- the queue, the retry policy, the
 * worker, the metrics, the report UI -- is identical in both modes. That is the
 * point: the load test exercises the real pipeline, not a parallel fake of it.
 */
export function getGrader(modeOverride?: GraderMode): Grader {
  const mode = (modeOverride ?? process.env.GRADER_MODE ?? "mock") as GraderMode;
  switch (mode) {
    case "real":
      return new RealGrader();
    case "mock":
    case "replay":
      return new MockGrader();
    default:
      throw new Error(`unknown GRADER_MODE: ${mode}`);
  }
}

export function currentMode(): GraderMode {
  return (process.env.GRADER_MODE ?? "mock") as GraderMode;
}

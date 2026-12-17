import { GoblinMark } from "./Goblin";

export function Brand({ right }: { right?: React.ReactNode }) {
  return (
    <header className="site">
      <a href="/" className="brand">
        <GoblinMark />
        <span>
          Goblins
          <small>Auto-Grader</small>
        </span>
      </a>
      {right}
    </header>
  );
}

/**
 * Shown whenever the deployment is running the mock grader, so nobody mistakes
 * simulated feedback for real grading.
 *
 * This is a server component reading GRADER_MODE at request time on purpose. The
 * obvious alternative -- inlining NEXT_PUBLIC_GRADER_MODE at build time -- means
 * flipping the env var on Vercel leaves the banner lying until the next deploy,
 * which is the one thing this banner must never do.
 */
export function ModeBanner() {
  const mode = process.env.GRADER_MODE ?? "mock";
  if (mode === "real") return null;
  return (
    <div className="banner warn">
      <span aria-hidden>🧪</span>
      <span>
        <strong>Mock grader active.</strong> Scores and feedback on this deployment are simulated for
        load testing — no model is being called. Set <code>GRADER_MODE=real</code> to grade for real.
      </span>
    </div>
  );
}

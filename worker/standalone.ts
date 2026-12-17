/**
 * Always-on worker.
 *
 * Two deployment shapes are supported and they share all their logic:
 *   - serverless: /api/worker, started by the nudge layers in lib/kick.ts;
 *   - always-on: this process, run next to the app (a container, a Fly machine,
 *     `npm run worker` locally).
 *
 * The always-on shape is strictly better for grading -- no cold starts, a warm
 * connection pool, and concurrency you control directly rather than inferring
 * from how many instances the platform happened to spin up. The serverless
 * shape exists because it deploys with the app in one `vercel deploy`, which is
 * what the brief asks for. docs/DECISIONS.md explains when to switch.
 */
import { drain, queueDepth } from "../lib/queue";
import { currentMode } from "../lib/grader";

const IDLE_SLEEP_MS = Number(process.env.WORKER_IDLE_SLEEP_MS ?? 750);

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log(`\n${sig} received — finishing in-flight grades, then exiting.`);
  });
}

async function main() {
  console.log(
    `worker up · mode=${currentMode()} · concurrency=${process.env.WORKER_CONCURRENCY ?? 16}`,
  );

  while (!stopping) {
    const report = await drain({ budgetMs: 10_000 });
    if (report.claimed > 0) {
      const depth = await queueDepth();
      console.log(
        `drained ${report.graded} graded, ${report.failed} failed, ${report.retried} retried ` +
          `in ${report.elapsedMs}ms · queue=${depth.queued}/${depth.grading}`,
      );
    } else {
      await new Promise((r) => setTimeout(r, IDLE_SLEEP_MS));
    }
  }

  console.log("worker stopped cleanly.");
  process.exit(0);
}

main().catch((err) => {
  console.error("worker crashed:", err);
  process.exit(1);
});

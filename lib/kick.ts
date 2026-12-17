/**
 * Nudge the worker route to start a drain.
 *
 * On a long-lived server the standalone worker is already looping and this is a
 * nicety. On Vercel there is no background process between requests, so
 * *something* has to start a drain, and the queue only works if that something
 * cannot be lost. Four mechanisms, layered so each covers the one before:
 *
 *   1. submit  -- the submission route nudges as soon as a row is queued;
 *   2. chain   -- a drain that runs out of time budget with work still waiting
 *                 nudges its own successor (app/api/worker/route.ts);
 *   3. recover -- anyone *waiting* on a stale job re-nudges it: the student's
 *                 own status poll, and the teacher's dashboard poll. A job can
 *                 only sit un-nudged while nobody at all is looking at it;
 *   4. cron    -- a scheduled sweep for exactly that case (vercel.json).
 *
 * (3) exists because (4) cannot be the safety net: Vercel's Hobby plan only
 * allows *daily* crons -- a per-minute schedule fails the deployment -- and cron
 * delivery is documented as best-effort on every plan.
 *
 * All of it is safe to over-trigger: an extra drain finds nothing to claim and
 * exits, and the global in-flight ceiling in lib/queue.ts means more drains
 * never means more concurrent model calls.
 */

export type KickReason = "submit" | "chain" | "recover";

let inFlight = 0;
let pending = false;
let warned = false;
const MAX_IN_FLIGHT = Number(process.env.MAX_KICKS_IN_FLIGHT ?? 2);

export async function kickWorker(origin: string, reason: KickReason = "submit"): Promise<void> {
  if (process.env.DISABLE_WORKER_KICK === "1") return;

  // Fault injection for load tests: drop this fraction of submit-time nudges on
  // the floor, to prove the recovery path instead of assuming it. Never set in
  // production. See load/README.md, "nudges lost".
  if (reason === "submit" && Math.random() < Number(process.env.FAULT_DROP_SUBMIT_NUDGE ?? 0)) return;

  // Coalesce: under a spike every submission would otherwise start its own
  // drain. But a skipped nudge must not be forgotten -- a drain that is just
  // finishing will not see a job inserted a millisecond later -- so remember
  // that one was wanted and fire it when a slot frees up.
  if (inFlight >= MAX_IN_FLIGHT) {
    pending = true;
    return;
  }

  inFlight++;
  try {
    // WORKER_ORIGIN overrides where the nudge is sent, for setups where the
    // request's own origin is not reachable from inside the function (a proxy
    // in front of `next start`, say). Normally unset.
    const res = await fetch(`${process.env.WORKER_ORIGIN ?? origin}/api/worker`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-worker-secret": process.env.WORKER_SECRET ?? "",
      },
      body: JSON.stringify({ source: reason }),
      cache: "no-store",
    });
    if (res.status === 401 && !warned) {
      warned = true;
      // The one misconfiguration that silently stops all grading. Say so loudly.
      console.error(
        "[goblins] /api/worker rejected the nudge (401) — nothing will be graded until this is fixed. " +
          "Either WORKER_SECRET is missing/mismatched, or this is a Vercel *preview* deployment: those " +
          "sit behind Vercel Authentication by default, which blocks the app calling itself. Use the " +
          "production URL, or turn Deployment Protection off for previews.",
      );
    }
  } catch {
    /* best-effort by design; the layers above are the guarantee */
  } finally {
    inFlight--;
  }

  if (pending) {
    pending = false;
    await kickWorker(origin, reason);
  }
}

/** How long a job may wait before whoever is polling for it re-nudges. */
export const STALE_AFTER_MS = Number(process.env.STALE_NUDGE_MS ?? 5_000);

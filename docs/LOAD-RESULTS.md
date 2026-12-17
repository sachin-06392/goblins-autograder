# Load-test results

Ten development runs (2,040 submissions) plus one run against the live Vercel
deployment. The raw report for each is in [`docs/load-results/`](load-results/).

## On Vercel (2026-12-16)

Run **V1**: `node load/run.mjs` with defaults against the production deployment
(Vercel Hobby, Neon Postgres via its pooled connection, `GRADER_MODE=mock`
replaying the **calibrated** profile, load generator on a laptop in the US).
Report: [`V1-vercel-one-class-30x5.json`](load-results/V1-vercel-one-class-30x5.json).

| Run | Load | Concurrent grades | Accept p95 | End-to-end p50 / p95 / p99 | Dropped | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| **V1** one class, testing day | 150 over ~6 min, peak 10 / 10s | 32 (default) | 244 ms | 2.7s / 4.6s / 4.7s | 0 | **SHIP** |

- All 150 accepted and graded; 0 failed, 0 stuck. One injected failure was
  retried and then graded (`retried: 1`, `exhausted: 0`): the retry path ran on
  Vercel. One is fewer than the ~5 expected at the floored 3.5% rate, but
  within chance for 150 draws.
- Server-side: queue wait p95 250 ms (max 1.5s), grade p95 3.0s, which matches
  the calibrated profile it replays.
- Accept p95 is 244 ms here against ~10 ms in development. The difference is the
  network: a laptop to Vercel to Neon, against everything on one box before. It
  is well inside the 800 ms budget.
- What this does **not** show: a real model under load (grades were replayed,
  not made), the burst and fault scenarios on Vercel (only run in development so
  far), or any size above one class.

The ten development runs below predate both calibration and deployment.

## Read this first: what these numbers are, and are not

- **They were produced in a build sandbox, not on Vercel.** The sandbox could not
  reach npm, so the app's real route handlers, queue, graders and load harness
  were run under a plain Node HTTP server with small stand-ins for `next/server`
  and the `pg` driver, against a real Postgres 16, on a 2-core machine with the
  load generator on the same box. See [`VERIFICATION.md`](VERIFICATION.md).
- **Grading latency is a placeholder.** The mock grader replayed its built-in
  default profile (median 2.4s, p90 7s, max 20s), which is a deliberately
  pessimistic guess — the sandbox could not reach the model gateway to measure a
  real one. Almost all of the end-to-end p95 below is that guessed tail.
- So: **trust the shapes, not the absolute figures.** What transfers is the
  behaviour — nothing is dropped, accept latency stays flat, throughput scales
  with one dial, each fault degrades the way the design says it should. The
  numbers to quote come from re-running `node load/run.mjs` against the real
  deployment after `npm run calibrate`. That is one command; it is what the
  harness is for.

- **Since these runs (2026-12-16):** `npm run calibrate` has measured the real
  model, `openai/gpt-4o-mini` via the gateway, from a laptop, at p50 1.85s, p90
  2.78s, max 3.31s. That is well inside the guessed profile above, so on latency
  these ten runs are pessimistic. None of them has been re-run against the
  calibrated profile yet, and none has run on Vercel.

Budgets (from `load/thresholds.json`): accept p95 ≤ 0.8s · end-to-end p95 ≤ 20s ·
end-to-end p99 ≤ 45s · no submission dropped · grading failures ≤ 2%.
"End-to-end" is submit → the student's own status poll first sees a score.

## Summary

| Run | Load | Concurrent grades¹ | Accept p95 | End-to-end p50 / p95 / p99 | Dropped | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| **A** one class, testing day | 150 over ~6 min, peak 12 / 10s | 32 (default) | 10 ms | 4.2s / 16.2s / 19.2s | 0 | **SHIP** |
| **G2** four classes, testing day | 600 over ~6 min, peak 34 / 10s | 32 (default) | 9 ms | 4.2s / 16.3s / 24.2s | 0 | **SHIP** |
| **G1** four classes, undersized | 600 over ~6 min, peak 41 / 10s | 8 | 9 ms | 60s / 116s / 120s | 0 | NO-SHIP |
| **B1** burst of 150, undersized | 150 at once | 8 | 285 ms | 40s / 80s / 88s | 0 | NO-SHIP |
| **B2** burst of 150 | 150 at once | 32 (default) | 232 ms | 12.3s / 24.4s / 30.4s | 0 | NO-SHIP |
| **B3** burst of 150, raised | 150 at once | 48 | 202 ms | 6.4s / 18.3s / 28.4s | 0 | **SHIP** |
| **D0** burst of 60 (baseline for faults) | 60 at once | 32 (default) | 208 ms | 6.4s / 16.5s / 20.9s | 0 | **SHIP** |
| **D1** fault: every submit nudge lost | 60 at once | 32 (default) | 200 ms | 10.4s / 24.6s / 30.1s | 0 | NO-SHIP |
| **F** fault: hostile model provider | 60 at once | 32 (default) | 258 ms | 4.4s / 14.5s / 20.8s | 0 | **SHIP** |
| **E** fault: worker dies mid-grade | 60 at once | 16 (one worker) | 253 ms | 16.5s / 40.4s / 42.1s | 0 | NO-SHIP |

¹ The most grades that could be in flight at once. In this single-process
harness at most two drains ran side by side, so it is
`min(MAX_GLOBAL_IN_FLIGHT, 2 × WORKER_CONCURRENCY)`: the defaults (16, 32) give
32; the "undersized" runs used (4, 16), giving 8; the "raised" run used (24, 48).
On Vercel several instances can drain at once, so the global ceiling is the
number that binds.

Across all ten runs: **2,040 submitted, 2,040 graded, 0 dropped, 0 stuck, 0 failed.**

## What the runs say

### 1. A realistic testing day passes, for one class and for four

Run A is the shape the brief describes: students start over ~90 seconds, then work
through five problems at their own pace, producing a spike on problem 1 that
smears out afterwards. Queue wait p95 was 249 ms — submissions were picked up
almost immediately, and the wait was the (placeholder) model. G2 is the same day
with four classes at once: 600 submissions, same result.

### 2. Accepting a submission never gets slow

Accept p95 was 9–10 ms on the testing-day runs and under 300 ms even when 150
submissions with ~140KB images landed in the same instant. The handler does one
insert and never calls the model, so however far behind grading falls, students
are never told "try again" — their work is safely stored and they see "marking
your work…".

### 3. Where it breaks: grading throughput, and nothing else

The system does not fall over; it falls *behind*. G1 and B1 run the same loads as
G2 and B2 with a quarter of the grading concurrency, and end-to-end time goes from
seconds to a minute or two. Nothing is lost in any of them.

That makes capacity one number. With a model that takes *t* seconds on average,
(concurrent grades) / *t* is the sustained grades per second. At the placeholder
profile's ~3.7s mean:

| Concurrent grades | Burst of 150: end-to-end p95 |
| --- | --- |
| 8 | 80s |
| 32 (default) | 24s |
| 48 | 18s |

**With defaults, the latency budget breaks somewhere between 60 and 150
simultaneous submissions**: a burst of 60 passes (D0, p95 16.5s) and a burst of
150 — five classes all pressing Submit in the same second — misses the 20s p95
budget by 4s (B2). That is harsher than any real testing day modelled here, and
the fix is a config value, not a redesign. The ceiling exists to protect the model budget and
the provider's rate limit; raise it as far as those allow.

### 4. Faults degrade speed, never correctness

- **Every submit-time nudge lost (D1).** With the primary trigger disabled
  entirely, every submission was still graded, because each waiting student's poll
  re-nudges a job that has sat for 5 seconds. Cost: about 4 seconds at the median
  (6.4s → 10.4s). This matters beyond the fault case — it is why the design does
  not need a per-minute cron, which Vercel's Hobby plan does not allow.
- **Hostile provider (F).** 15% rate-limit errors, 3% malformed replies, 2%
  timeouts. Eight of sixty needed a retry; none failed; the verdict stayed SHIP.
- **Worker dies holding 16 jobs (E).** A replacement started five seconds later.
  All sixty were graded — eighteen on a second attempt. The orphaned jobs waited
  for their lease to expire (15s in this run), which is what pushed p95 to 40s.
  Lease length is the recovery-time dial; it must stay above the per-call timeout.

### 5. Things the load test found that reading the code had not

This is the argument for having the harness at all. Each of these was a real
defect in the first version, found by a run and then fixed:

1. **A third of a burst stranded.** A drain stops at its time budget; once the
   burst was over nothing started another. 51 of 150 submissions were still queued
   after five minutes. Fixed by chaining drains, and by poll-driven recovery.
2. **A request timeout equal to the latency budget.** One run showed a 62-second
   wait — what a single simulated upstream timeout (then 45s) plus its retry adds
   up to. A timeout that long *is* a p99 breach for whoever hits it. The per-call
   timeout is now 20s, inside the budget, so a timeout plus a retry still fits;
   the slowest wait in the same test afterwards was 32s.
3. **Idle slots ignoring new work.** A drain with spare capacity only re-checked
   the queue when a running grade finished. Queue wait p95 on a single quiet class
   went from 4.9s to 0.6s with that fix alone (0.25s in the final run above).
4. **The mock failing differently from the real client.** It treated malformed
   output as permanent while the real client retries it, so the failure-rate check
   was measuring a fiction.
5. **Client and server clocks subtracted from each other** in the harness's own
   end-to-end figure — harmless locally, wrong against a remote deployment.
6. **Metrics not attributable to a run.** `/api/metrics` now takes an assignment
   scope, so a test reads back only its own class.

## Reproducing

```bash
node load/run.mjs --students 30  --problems 5 --window 300                  # A
node load/run.mjs --students 120 --problems 5 --window 240                  # G
node load/run.mjs --shape burst --students 30 --problems 5                  # B
node load/run.mjs --shape burst --students 20 --problems 3                  # D0
# D1: start the server with FAULT_DROP_SUBMIT_NUDGE=1
# F:  start the server with LATENCY_PROFILE_PATH pointing at a profile with
#     transientFailureRate 0.15, malformedRate 0.03, timeoutRate 0.02
# E:  run `npm run worker` with DISABLE_WORKER_KICK=1 on the server, kill it
#     mid-run, start another
```

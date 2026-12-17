# What has actually been verified

A record of what was tested and how, so the claims in the README can be checked
rather than taken on trust — and so the gaps are stated rather than implied.

## The one caveat that frames everything else

This was built in a sandbox that could reach neither the npm registry nor the
model gateway. Since then it has been checked on a real machine, step by step;
the section below this one records each step as it happened. As of now:

- **`next build` passes** (Next.js 15.5.31, Node 22.23.2, macOS).
- **Deployed to Vercel production** (Hobby plan) and load-tested there in mock
  mode: one class, 150 submissions, SHIP.
- **Live model calls work**: 20/20 through Vercel AI Gateway to `openai/gpt-4o-mini`,
  from a laptop, not from Vercel.

## Verified on a real machine, after the sandbox

| Date | Step | Result |
| --- | --- | --- |
| 2026-12-16 | `npm install` | clean; resolved Next 15.5.31, React 19.3.1, pg 8.23.1. `npm audit` reports a PostCSS advisory via Next's bundled copy (build-time CSS processing only; the fix requires Next 16) |
| 2026-12-16 | `npm run build` | passed first time, no code changes; all 14 routes compiled, Next's own lint and type check included |
| 2026-12-16 | `npm run typecheck` | passes against the real `@types/react` 19, not stand-ins |
| 2026-12-16 | `npm run test:load`, `npm run test:unit` | 10/10 and 19/19 passing |
| 2026-12-16 | `npm run migrate` | schema applied to a managed Neon Postgres (us-east-2) via its **pooled** connection string |
| 2026-12-16 | `npm test` | 37/37 passing, none skipped. The 8 queue tests (`SKIP LOCKED`, the advisory-locked global ceiling, lease expiry) ran against that Neon database through its connection pooler, with the real `pg` driver 8.23.1 |
| 2026-12-16 | `GRADER_MODE=real npm run calibrate` | **first live model calls.** 20/20 succeeded via Vercel AI Gateway, `openai/gpt-4o-mini`, 53KB whiteboard PNG, called from a laptop in the US (not from a Vercel function). Latency p50 1.85s, p90 2.78s, max 3.31s. No 429s, timeouts or malformed replies. `lib/grader/real.ts` needed no changes: the `json_schema` request shape was accepted as written. The one correct sample answer scored 10/10 on all 20 calls (a consistency signal, not an accuracy measurement) |
| 2026-12-16 | calibration fix | the observed 0/20 failures would have made the mock inject *no* failures, leaving the retry path untested in every load test. `calibrate.ts` now records the raw counts under `observed` but never sets a replayed failure rate below the default (2% transient, 0.5% timeout, 1% malformed). The committed `db/latency-profile.json` had this rule applied by hand rather than by re-running the 20 calls; its latencies are the measured ones |
| 2026-12-16 | `npm run build` after calibration | `db/latency-profile.json` is traced into the `/api/worker` and `/api/submissions` bundles, so a deployment replays it |
| 2026-12-16 | `vercel deploy --prod` | built and deployed on Vercel (Hobby) first time with no code changes, including the daily cron in `vercel.json`. Production URL is public (not behind Vercel's login); `/api/metrics` reports `mode: mock` and reads Neon; `/api/worker` answers 401 without the secret |
| 2026-12-16 | `node load/run.mjs` against production | run V1 in `LOAD-RESULTS.md`: 150/150 graded, 0 dropped, accept p95 244 ms, end-to-end p95 4.6s, **SHIP** |
| 2026-12-17 | accuracy harness | 240 synthetic answers, 2,163 real grading calls across 6 models and 3 versions of the instructions, $3.78. Found two models awarding marks to blank boards, and the production model to be the most expensive and too harsh on human error. Production moved to `google/gemini-3.5-flash-lite` with read-first instructions: 84% → 95–97% within range on held-out answers. Full results in [`ACCURACY.md`](ACCURACY.md) |
| 2026-12-17 | `npm run calibrate` with the new model | 20/20 ok, p50 1.31s, p90 1.63s, max 1.76s; the sample answer scored 10/10 every time. `db/latency-profile.json` replaced |
| 2026-12-17 | `npm test`, `npm run build` after the grader change | 38/38 passing against Neon (one test added), build clean |
| 2026-12-17 | redesign (themes, mascot, score reveal, teacher stats) | typecheck clean, 20/20 unit tests, build clean. `npm run test:e2e` passed against the local dev server (mock mode, Neon): every step, no console errors, no failed requests. The e2e now stages its "needs review" row with node-postgres instead of the `psql` binary, which this machine does not have. Every page was screenshotted in all three themes at 1280px, in dark mode, and at 390px (phone) with no console errors |

Everything below was run for real, but on a *harness*: the app's actual route
handlers, queue, graders, and React components, executed under a plain Node HTTP
server with two small stand-ins — one for `next/server` (request/response
objects and `after()`), one for the `pg` driver (which speaks the real Postgres
wire protocol to a real Postgres 16). The harness is not in this repo; it is
scaffolding, not product. What it means in practice:

| Verified here | Not verified here |
| --- | --- |
| every route handler's logic, against real Postgres | Next.js's routing at runtime (the build itself now passes) |
| the queue's locking behaviour (since also on pooled Neon, real `pg`) | — |
| the UI's behaviour in a real browser | Vercel's runtime beyond one class of load: bursts, faults, real-model grading |
| the load harness, end to end | accuracy on real children's work (synthetic accuracy is measured: [`ACCURACY.md`](ACCURACY.md)); model latency from inside Vercel |

`npm install && npm run build` now passes, and `npm run calibrate` has made real
model calls (above). What remains unverified is everything that only happens on
Vercel.

## Tests (38, all passing)

**Queue, against real Postgres — `lib/queue.test.ts` (8).** These depend on row
locking, so the database is not mocked.

- every queued submission is graded exactly once
- five concurrent drains over 40 jobs never grade one twice
- eight drains allowed 10 each, with the global ceiling at 6, peak at ≤ 6 in flight
- a drain that runs out of time reports the work it left
- a transient failure is retried — after its backoff, not before — and succeeds
- a job that keeps failing stops at `MAX_ATTEMPTS` and lands in `failed`
- a permanent failure (e.g. budget exhausted) is not retried at all
- a worker that dies holding jobs: its live lease is respected, and once it
  expires the jobs are re-graded on a second attempt

**Real grader, against a stand-in gateway — `lib/grader/real.test.ts` (12).**
These prove our side of the wire, not the gateway's: the request matches the
documented shape (bearer auth, `json_schema` structured output, image as an
`image_url` data URL); a model that awards 99/4, a negative score, or an invented
criterion is clamped, zeroed, and dropped; 408/429/5xx are retryable while
400/401/402/403/404 are not; malformed, empty, and HTML replies are retryable
rather than crashes; a hung upstream times out; every grading request asks for a
read-first `transcription` before any score, and the transcription is returned
with the grade (added 2026-12-17, see `ACCURACY.md`).

**Mock grader — `lib/grader/mock.test.ts` (8).** Sampled latency reproduces its
profile; scores never exceed the rubric; identical input gives identical scores;
failures are injected at the configured rate, and the default profile is asserted
to inject *some* — otherwise every load test would pass with the retry path
untested.

**Load model — `load/model.test.mjs` (10).** Every student submits every problem
once, in order; the testing-day shape really produces a spike (peak > 1.5× mean);
the percentile maths is right at the edges.

## Browser end-to-end — `e2e/flow.mjs`

Run in headless Chromium against the harness, in mock mode and again with the
real grader pointed at a stand-in gateway. It fails on any console error or
unexpected failed request. Covered:

- teacher creates an assignment; rubric edits save and survive a reload
- student joins by typing the code in lower case; an empty submission is refused
- drawing, undo, submit; the score and per-criterion breakdown appear
- reloading mid-grade returns to "marking your work", not to a blank board
- the same student on a fresh browser (different-case name) resumes with their
  work intact, and is not duplicated in the teacher's report
- the teacher's link works from a fresh browser and shows the class report
- the teacher opens a submission, sees the actual whiteboard image, overrides the
  score; an out-of-range override is refused
- a submission the grader gave up on shows "needs review" and can be marked by hand
- a bad class code and a bad teacher link show a friendly message

Not covered by the e2e: the visual theme switch (`?theme=`) and the animations
(score count-up, confetti), which were checked by eye from screenshots only.

## Load tests

Ten development runs, 2,040 submissions, none dropped, plus one run on the live
Vercel deployment (150 submissions, SHIP). Results and their caveats are in
[`LOAD-RESULTS.md`](LOAD-RESULTS.md), raw reports in `docs/load-results/`.

A separate soak of the queue alone — 20,000 jobs with 20 ms stand-in grades
through three concurrent drains — completed in under 20 seconds, with retries
matching the configured 3.5% failure rate (705 jobs needed a second attempt
against ~700 expected; one of the 20,000 exhausted all three, against ~0.9
expected). The queue is not the bottleneck; the model is.

## Checked against documentation rather than by running

Things that could not be executed here were at least read up on, and three of
them changed the code:

- **Gateway API** (Vercel docs, Dec 2026): endpoint, auth, image format confirmed.
  Structured output is documented as `json_schema`; the first draft used
  `json_object` and would likely have failed on its first real call.
- **Cron on Hobby**: a schedule more frequent than daily *fails the deployment*.
  The first draft relied on a per-minute cron as its safety net. It no longer does.
- **Vulnerable Next.js versions are refused at deploy**. The first draft pinned
  15.1.6, which is on that list. `package.json` now takes the patched 15.5 line.

## Type checking

`tsc --strict` passes on the whole project, React components included, against
the real `@types/react` 19 (2026-12-16). In the sandbox the components could only
be checked against stand-in React types.

## Known unknowns, in the order I would check them

1. ~~`npm run build`~~ — passes as of 2026-12-16, unchanged code.
2. ~~`npm run calibrate`~~ — ran 2026-12-16; real calls work and
   `db/latency-profile.json` holds measured latency. The ten runs in
   `LOAD-RESULTS.md` predate it and still describe the guessed profile.
3. `after()` on Vercel — indirectly confirmed by run V1: queue wait p95 was
   250 ms (max 1.5s). Had the submit nudge been lost, the recover layer would
   only have picked jobs up after 5s (`STALE_NUDGE_MS`). Not inspected directly
   in function logs.
4. ~~A pooled, remote Postgres~~ — the queue tests pass against Neon through its
   connection pooler (2026-12-16). Not yet observed under production load on Vercel.
5. Accuracy — measured on 240 synthetic whiteboard answers, not yet on real
   children's work scored by teachers. See [`ACCURACY.md`](ACCURACY.md).

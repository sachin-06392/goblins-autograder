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
| 2026-12-17 | teacher-style learning, measured | `npm run accuracy:learn`: a simulated teacher with three house rules, six corrections, held-out problems: graded the teacher's way 1% → 93%, other kinds 97% → 96%. Tuned over five versions on the dev split first; $1.09. Details in [`ACCURACY.md`](ACCURACY.md#learning-a-teachers-style-added-2026-12-17) |
| 2026-12-17 | teacher-style learning, live end to end | local server with `GRADER_MODE=real`, real model, Neon: a teacher corrected one copy slip (8.5 → 7, with a reason); a classmate's copy slip **on a different problem** was then graded 7 and showed which correction it followed and why; fully correct work stayed 10/10; the student-facing payload did not contain the classmate's name; the CSV export matched the report. The first run found two bugs, both fixed and covered by tests: re-marking also re-rolled grades that had already seen the correction (one flipped back to 8.5), and a followed correction could leave the model's "half points" note beside 0/3 |
| 2026-12-17 | teacher-style learning **on production** | after deploying: the same live flow against https://goblins-autograder-beige.vercel.app with real grading. A correction on Q1 (8.5 → 7, with a reason) was followed for the same kind of slip on Q2 (7, 🍎, with the grader's reasoning shown to the teacher); correct work stayed 10/10; re-marking re-graded only the answer marked before the correction (8.5 → 7); the student payload carried no classmate's name; teacher page had no console errors; CSV export served as `text/csv` |
| 2026-12-17 | `npm test` | 56/56 passing against Neon (load model 10, unit 35, queue 11; 18 added for learning and CSV export) |
| 2026-12-17 | `npm run test:e2e` | passed (mock mode, Neon), now including: a score change with a reason teaches the grader, the class is re-marked, and grades download as CSV (gradebook and every answer). No console errors, no failed requests |
| 2026-12-17 | local burst, 60 submissions, mock | 60/60 graded, 0 failed, end-to-end p95 5.8s. Accept p95 1.36s failed its 800 ms budget **on a laptop dev server talking to Neon over the internet**; the same test against the previous commit in the same setup measured 2.0s median accepts, so this is the setup, not the change (production measured 244 ms). Not re-run on Vercel: that needs the deployment switched to mock mode |
| 2026-12-17 | **real-model load tests on production** | five runs, 660 real grades, $0.78 by the gateway's own per-call cost (`docs/LOAD-RESULTS.md`). One class passes every budget: testing day (accept p95 253 ms, graded p95 2.9s) and 60 submissions at once (461 ms, 4.9s). 150 at once grades everything (p95 7.0s) but fails accept p95 (1.1s vs 0.8s); a first run at 3.3s found the function region (Virginia, database in Ohio) and a three-query accept, both fixed. 97–99% of grades in the teacher-accepted range in every run; 0 failed |
| 2026-12-17 | zero-cost platform probe | 150 refused submissions (made-up student token: one query, nothing graded) against production, four ways: from idle, warm, tiny body, with 150 students polling. Accept p95 124–769 ms, 0–15 cold starts. Shows the remaining cold starts under real load come from grading running alongside, not from accepting |
| 2026-12-17 | `npm test` / `npm run test:e2e` after the load fixes | 57/57 (one new queue test: a drain blocked by the ceiling yields); e2e passed, now starting with `e2e/accept.mjs`: 13 checks on who may submit (own class by header and cookie; another class's token, cookie or token-under-this-cookie-name, no token, made-up token: 401; unknown or malformed problem: 404; re-submit replaces; Server-Timing present) |
| 2026-12-17 | tried and reverted: worker answers before draining | in development it started 311 drains for 150 submissions and end-to-end p95 rose from 9.6s to 30.9s; not shipped |
| 2026-12-17 | learning, version 7 (held out) | three rules: graded the teacher's way 1% → 100%, other kinds 97% → 98% (was 93% / 96%); one correction: 90% (was 80%); a fourth rule for wrong-operation answers, found by the load tests: 50% → 80%, other kinds 95% → 97%. Tuned on dev first (versions 6 and 7), each held-out run once. `docs/ACCURACY.md` |
| 2026-12-17 | `npm test`, `npm run test:e2e`, build, after learning v7 | 57/57; e2e passed (13 request checks, then the full flow); build clean |
| 2026-12-17 | learning v7 **on production** | same live flow as before, real grading: a correction on Q1 followed for the same kind of slip on Q2 (🍎, with the grader's reasoning); correct work stayed 10/10; re-mark changed only the earlier answer (8.5 → 7); no classmate's name in the student payload |
| 2026-12-17 | grader v3 on **fresh** problems 21–30 (written before any v3 change, never used for tuning) | 99% in range over three runs (357/360), 11 of 12 kinds at 100%, no large misses; v2 on the same answers 96%. The three misses are one item graded identically each time. Tuned on problems 1–20 only (100% / 100% there by the end). `docs/ACCURACY.md`, "Raising it to 99%" |
| 2026-12-17 | dataset fix | two "answer only" items showed working (`8/12 + 3/12 = 11/12`, `3 × 6 = 18 girls`) because they were cut from the last line of the full solution; now the bare answers. Found by reading the v2 misses |
| 2026-12-17 | learning, final design, on **fresh** problems | grade and match as separate calls, matcher with its own instructions, majority of three: three rules 3% → 100% the teacher's way, other answers 99% (identical to no corrections); one correction 100%; wrong-operation rule 50% → 80% |
| 2026-12-17 | `npm test`, `npm run test:e2e`, build, after v3 and the learning redesign | 60/60 (unit 38: new tests that the grade call never sees corrections, that the matcher awards nothing, the majority vote, and that the check comes before the marks); e2e passed (13 request checks, then the full flow); build clean |
| 2026-12-17 | grader v3 + learning v15 **on production** | real grading. Base grades correct (copy slips 8.5, full work 10) and the teacher view stores the grader's written check; no classmate's name in the student payload. **Failed:** a single correction on "17 copied as 71" was not followed for "26 copied as 62" (all three matchers declined). Two fixes tried on dev (versions 16, 17 in `ACCURACY.md`); neither shipped, the second because it matched unrelated answers. Production stays on v15, with this case documented as a known miss |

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

## Tests (60, all passing; plus 13 request checks in `npm run test:e2e`)

**Queue, against real Postgres — `lib/queue.test.ts` (12).** These depend on row
locking, so the database is not mocked.

- every queued submission is graded exactly once
- five concurrent drains over 40 jobs never grade one twice
- eight drains allowed 10 each, with the global ceiling at 6, peak at ≤ 6 in flight
- a drain that finds the global ceiling full leaves within 2s, reports that it
  yielded (so no successor is chained), and nothing is stranded or graded twice
- a drain that runs out of time reports the work it left
- a transient failure is retried — after its backoff, not before — and succeeds
- a job that keeps failing stops at `MAX_ATTEMPTS` and lands in `failed`
- a permanent failure (e.g. budget exhausted) is not retried at all
- a worker that dies holding jobs: its live lease is respected, and once it
  expires the jobs are re-graded on a second attempt
- a teacher's correction reaches every later grade in the class; a switched-off
  correction does not; re-marking re-grades only the grader's own grades made
  before the latest correction, never the teacher's, and records the old score
  and which correction was followed
- re-marks are claimed after live submissions, one slot at a time
- a re-mark that fails restores the grade the student already had, instead of
  turning a marked answer into "needs review"

**Real grader, against a stand-in gateway — `lib/grader/real.test.ts` (20).**
These prove our side of the wire, not the gateway's: the request matches the
documented shape (bearer auth, `json_schema` structured output, image as an
`image_url` data URL); a model that awards 99/4, a negative score, or an invented
criterion is clamped, zeroed, and dropped; 408/429/5xx are retryable while
400/401/402/403/404 are not; malformed, empty, and HTML replies are retryable
rather than crashes; a hung upstream times out; every grading request asks for a
read-first `transcription` before any score, and the transcription is returned
with the grade (added 2026-12-17, see `ACCURACY.md`), and an `answer_check`
after it and before any marks (v3), ending in the limits it triggers.
Seven of them are for learning: with no corrections the prompt and schema are exactly the
measured ones; with corrections there are four calls, and the grading call never
sees the corrections while the three matcher calls award nothing; a correction
applies only when a majority of matches choose it; corrections reach the
matcher (never the classmate's name), with the corrected work and the
question "would the teacher give this the same mark?"; a named correction's total
is applied by code, and an out-of-range one is ignored; the follow-through
arithmetic stays within each criterion and never leaves a contradicting note.

**Learning — `lib/learning.test.ts` (4).** Only an override with something to
learn from teaches (a changed score or a reason, and a grade to correct); a
stored override becomes what the grader sees; a switched-off one does not;
students' feedback never includes whose correction their grade followed.

**Grade export — `lib/csv.test.ts` (6).** Quoting; a student name such as
`=HYPERLINK(...)` cannot become a spreadsheet formula; UTF-8 BOM for Excel; the
gradebook leaves unmarked answers blank (not zero) and says why; the detailed
export carries criteria, feedback and what the grader read.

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

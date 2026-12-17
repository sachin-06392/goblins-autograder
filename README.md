# Goblins Auto-Grader

A teacher writes a few problems, hands out a six-character code, and gets back every
student's score with a note on what they actually did. Students show their working
on a whiteboard and see how they were marked, criterion by criterion. When the
teacher disagrees with a mark — or the grader gives up on one — they open the
student's work and set the score themselves, and **the grader learns from it**:
every later answer in that class is marked the teacher's way when it is the same
kind of answer. Grades download as CSV for the school gradebook.

Two parts, matching the brief:

- **Part 1** — the working app (`app/`, `components/`, `lib/`)
- **Part 2** — load-testing infrastructure for the grading pipeline (`load/`, `scripts/calibrate.ts`)

| Read this | For |
| --- | --- |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | what was built, what was cut, and why |
| [`docs/ACCURACY.md`](docs/ACCURACY.md) | how accurate the grader is, measured on 240 answers, and what that changed |
| [`docs/LOAD-RESULTS.md`](docs/LOAD-RESULTS.md) | load tests on the live deployment grading with the real model, plus ten development runs: where it holds, where it breaks, what the dial does |
| [`docs/VERIFICATION.md`](docs/VERIFICATION.md) | exactly what has been tested, how — and what has not |
| [`load/README.md`](load/README.md) | running the load test and reading a NO-SHIP |

| | |
| --- | --- |
| ![Student whiteboard](docs/screenshots/3-student-whiteboard.png) | ![Score breakdown](docs/screenshots/4-student-score.png) |
| ![Teacher report](docs/screenshots/5-teacher-report.png) | ![Teacher reviewing a student's work](docs/screenshots/6-teacher-review.png) |
| ![Home](docs/screenshots/1-home.png) | ![Student finished](docs/screenshots/8-student-done.png) |

*(Screens captured in mock-grader mode — hence the banner and the placeholder feedback text.)*

![The grader following a teacher's correction, graded live by the real model](docs/screenshots/9-teacher-learning.png)

*Real grading: the teacher corrected Ava's copy slip on Q1 (8.5 → 7, "a wrong final answer is
wrong"). Ben then made the same kind of slip on a different problem; the grader matched it to the
correction, explained why, and marked it 7 (🍎). Cara's correct work stayed 10/10.*

**Look and feel.** The UI is built for kids first: a goblin mascot that waves, thinks while it marks,
and cheers; a score ring that counts up; stars, and confetti at 80%+; per-criterion meters; and a
graph-paper whiteboard with big touch targets. It follows the device's light/dark setting and respects
reduced-motion. Three colour themes ship; **spark** (violet + sunshine) is the default. Add
`?theme=midnight` (dark, teal/violet) or `?theme=notebook` (warm paper, coral) to any URL to try the
others — the choice sticks in that browser; `?theme=default` resets it. All themes are tokens in
`app/globals.css`; see `lib/theme.ts`.

**How accurate it is.** On 120 answers to problems written after all tuning was done, the grader
lands inside the range a teacher would accept **99% of the time** (357 of 360 grades over three runs;
11 of 12 kinds of answer at 100%), at about $0.0016 a grade. It reads the work first, then writes
down what it checked (is working shown, is each calculation right, is any step the wrong operation,
does the answer match the key) before it awards a mark. The teacher's detail view shows both
**what the grader read** and **what it checked**, so a misread is easy to spot and override.
Method and every run: [`docs/ACCURACY.md`](docs/ACCURACY.md).

**It learns the teacher's style.** Change a score and (optionally) say why — *"a wrong final
answer is wrong, even when the working was right"* — and that correction is shown to every later
grade in the class. Alongside each grade, three independent checks decide whether the teacher
would give this answer the same mark as one they corrected; if most say yes, code applies the
teacher's total, and if not, the grade is exactly what it would have been anyway. The teacher sees 🍎 on
every grade that followed one of their corrections, with the grader's reasoning, can switch any
correction off, and can **re-mark the class** their way (re-marks queue behind live students).
Measured on fresh problems with a simulated teacher: graded the teacher's way **3% → 100%** of
the time from six corrections, **100% from a single correction**, with other answers unaffected (99%). How, and the limits, in
[`docs/ACCURACY.md`](docs/ACCURACY.md#learning-a-teachers-style-added-2026-12-17). Code:
[`lib/learning.ts`](lib/learning.ts).

**Grades export.** *⬇ Grades (CSV)* gives one row per student, one column per question, ready for
Excel, Google Sheets or a gradebook import (unmarked answers are blank, not zero, and a Notes
column says why). *⬇ Every answer* gives one row per answer with the criteria, the feedback, the
teacher's reason and what the grader read. Student names are escaped so a name like
`=HYPERLINK(…)` cannot run as a formula.

---

## Running it locally

Needs Node 22.9+ and a Postgres 13+ you can write to.

```bash
npm install
cp .env.example .env.local        # set DATABASE_URL
npm run migrate
npm run dev                       # http://localhost:3000
```

By default `GRADER_MODE=mock`: nothing calls a model, nothing costs money, and a
banner in the UI says so. To grade for real, set in `.env.local`:

```bash
GRADER_MODE=real
AI_GATEWAY_API_KEY=...            # Vercel AI Gateway
```

then run `npm run calibrate` once — ~20 real calls, about 2 cents. It is the smallest
thing that exercises the live model path, and it records the latency profile the
mock replays from then on.

## Tests

```bash
npm test              # everything below except e2e
npm run test:load     # arrival model + statistics                      (10 tests)
npm run test:unit     # graders (stand-in gateway), learning, CSV export   (38 tests)
npm run test:db       # the queue and re-marking, against a real Postgres  (12 tests)
npm run test:e2e      # who may submit (13 checks), then the whole product loop in a real browser (needs `npm run dev`)
```

`test:db` is the one that matters most: it proves, against real row locks, that
concurrent workers never grade a submission twice, that a dead worker loses
nothing, that retries are bounded, and that the global concurrency ceiling holds.

Grading *accuracy* is measured separately, with real model calls (it costs about
$0.15 per 120 answers): `npm run accuracy`. See [`docs/ACCURACY.md`](docs/ACCURACY.md).

## Deploying to Vercel

1. Create a Postgres (Neon's free tier is enough) and copy its **pooled**
   connection string.
2. In the Vercel project's **Environment Variables**, set:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | the pooled connection string |
   | `WORKER_SECRET` | any long random string — **required**, see below |
   | `CRON_SECRET` | any long random string (letters and digits) |
   | `GRADER_MODE` | `mock` to load-test, `real` to grade |
   | `AI_GATEWAY_API_KEY` | when `GRADER_MODE=real` |

3. `vercel deploy --prod`
4. Once: `DATABASE_URL="<same string>" npm run migrate`

Three things that will bite if skipped:

- **`WORKER_SECRET` is mandatory.** The worker and admin endpoints fail *closed*
  in production without it — which means nothing gets graded. The server logs a
  loud error if that happens.
- **Use the production URL, not a preview URL.** Vercel puts preview deployments
  behind its own login by default. That blocks students, and it blocks the app's
  nudge to its own worker, so nothing would be graded. (The server logs this too.)
- **The cron in `vercel.json` is daily on purpose.** Vercel's Hobby plan rejects
  any schedule more frequent than that *at deploy time*. The app does not depend
  on it (see "How a submission gets graded"). On Pro, change it to `* * * * *`
  for a tighter safety net.

## Load testing

```bash
# a class working through an assignment on testing day
node load/run.mjs --url https://your-app.vercel.app --secret "$WORKER_SECRET"

# four classes at once
node load/run.mjs --url ... --secret ... --students 120

# everything at the same instant: the breaking-point probe
node load/run.mjs --url ... --secret ... --shape burst --students 150
```

Exits `0` on SHIP, `1` on NO-SHIP, `3` if the target is in `real` mode — it
refuses, on purpose. Each run writes a JSON report to `load/results/`.

**Deploy with `GRADER_MODE=mock` to load-test freely; flip to `real` to use it.**
The pipeline is the same code either way. That is the point of the switch.

To measure the real model under load on purpose, add `--real --max-spend <usd>`:
it refuses unless its estimate is under the ceiling, submits real student work,
and reports what the run cost and how many grades a teacher would accept.
**Measured on the live deployment, with real grading:** a class on testing day,
and a class submitting all at once, both pass every budget (accept p95 ≤ 0.46s,
graded p95 ≤ 4.9s, 97–99% of grades in range, $0.0012 a grade, measured with the grader before v3). Five classes in
the same ten seconds grade everything but accept p95 is 1.1s, over the 0.8s
budget ([`docs/LOAD-RESULTS.md`](docs/LOAD-RESULTS.md)).

---

## How a submission gets graded

```
student submits
      │
      ▼
POST /api/submissions ──► validate, INSERT one row (status=queued), return 202
      │                          never calls the model: a spike is N fast inserts
      ▼
  student polls            something must now start a drain. Four layers, each
  for their score          covering the one before:
      │
      │                    1 submit   the submission route nudges /api/worker
      │                    2 chain    a drain that runs out of time with work
      │                               left nudges its own successor
      └──────────────────► 3 recover  a poll that finds its job stale re-nudges
                                      — the student waiting is the watchdog
                           4 cron     scheduled sweep, for when nobody is looking
                                              │
                                              ▼
                              claimJobs()  FOR UPDATE SKIP LOCKED, under a
                                           global in-flight ceiling
                                              │
                                        grader.grade()
                                   real: AI Gateway vision call
                                   mock: replays measured latency + failures
                                              │
                            ┌─────────────────┴─────────────────┐
                       completeJob()                        failJob()
                     status = graded                 retry after backoff, or
                     score, feedback, timings        status = failed → the teacher
                                                     sees "needs review" and marks it
```

Each grade also sees this class's teacher corrections (`lib/learning.ts`), looked up
once per problem per drain. A teacher's "re-mark the class" re-queues the grader's
earlier grades with `queued_at` set; `claimJobs()` takes live submissions first, so a
re-mark never delays a student waiting on a first grade, and a re-mark that fails
puts the old grade back.

Timings are written onto the submission row. `/api/metrics` computes percentiles
from them, and the load test reads its verdict from the same place the UI reads
its scores.

## Layout

```
app/
  api/assignments/              create; teacher view; rubric edits
  api/assignments/[token]/submissions/[id]/
                                one student's work; teacher score override (+ reason)
  api/assignments/[token]/remark/   re-mark the class with the teacher's corrections
  api/assignments/[token]/export/   grades as CSV (gradebook or every answer)
  api/join, api/student/        student join, resume, own progress
  api/submissions/              the hot path: accept (202) and poll
  api/worker/                   drain the queue
  api/metrics/                  percentiles, queue depth, failure rates
  api/admin/fixture/            provision a synthetic class for load tests
  teacher/, s/                  teacher pages, student pages
components/                     whiteboard, dashboard, student flow
lib/
  grader/                       real (AI Gateway) | mock (replays measurements)
  queue.ts                      claim / complete / fail / drain
  learning.ts                   teacher corrections: store, select, re-mark
  csv.ts                        grade exports
  kick.ts                       the four nudge layers
  db.ts, ids.ts, auth.ts
load/
  run.mjs                       the load test
  thresholds.json               ship/no-ship budgets, with reasons
  k6-accept.js                  optional: accept-path throughput only
scripts/calibrate.ts            measure the real grader, teach the mock to imitate it
e2e/flow.mjs                    browser test of the whole loop
db/schema.sql                   one file, commented
```

## Environment

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | — | required; use the pooled string on serverless |
| `GRADER_MODE` | `mock` | `real` spends money |
| `AI_GATEWAY_API_KEY` | — | required when `real` |
| `GRADE_MODEL` | `google/gemini-3.5-flash-lite` | chosen by the accuracy harness, see [`docs/ACCURACY.md`](docs/ACCURACY.md) |
| `WORKER_SECRET` | — | required in production |
| `CRON_SECRET` | — | Vercel sends it on cron invocations |
| `WORKER_CONCURRENCY` | `16` | grades in flight per drain |
| `MAX_GLOBAL_IN_FLIGHT` | `32` | grades in flight across the whole deployment — the real dial |
| `GRADE_TIMEOUT_MS` | `20000` | per call; keep well inside the end-to-end budget |
| `MAX_ATTEMPTS` | `3` | then "needs review" |
| `LEASE_SECONDS` | `60` | must exceed `GRADE_TIMEOUT_MS` |
| `STALE_NUDGE_MS` | `5000` | how long a job waits before a poll re-nudges it |
| `POOL_MAX` | `8` | per instance — multiply by instance count |

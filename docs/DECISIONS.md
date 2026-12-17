# Decisions

What was built, what was deliberately left out, and where each shortcut stops being
acceptable.

---

## 1. The slice

The brief lists six things the feature does and then says: *decide the minimal
slice worth shipping.* Deciding is the exercise, so here is the reasoning rather
than just the result.

The product bet is that an auto-grader is worth a teacher's time **even with
real-time feedback off**. That bet lives or dies on one loop:

> write problems → hand out a code → students show work → scores and a class report

Everything in the brief that is not on that loop was cut. One thing that is *not*
in the brief was added, because the loop does not hold without it.

**Built**

| # | From the brief | Built as |
| --- | --- | --- |
| 1 | teacher creates an assignment and shares it | title + problems, 6-character class code |
| 2 | rubric generated, teacher can edit | generated per problem, fully editable, grader is clamped to it |
| 3 | student whiteboard to show and submit work | canvas with pen/eraser/undo, PNG to a vision model |
| 4 | score shown after submit, continue to next | per-criterion breakdown, then next problem |
| 5 | teacher report of progress and grades | student × problem grid, totals, per-problem class average |
| 6 | everything persists across devices | Postgres; teacher token, student code + name |
| + | *(not in the brief)* | teacher opens any submission, sees the work, overrides the score |

**Why the override was added.** An auto-grader that cannot be corrected asks a
teacher to trust it completely, and on a cheap model that trust is not yet earned
— the brief itself asks how accurate cheap models are. Without it, a wrong mark
is a dead end and a failed grade ("needs review") is a label with no action
behind it. It is small (one endpoint, one panel), it is what makes cheap-model
grading *safe to ship before accuracy is proven*, and every override is recorded
as `grader_mode='teacher'` — a free labelled example for measuring accuracy later.

**Cut, with reasons**

- **Teacher email auth.** Explicitly excused in the brief. An unguessable URL is
  the right trade at this stage: zero friction at the exact moment activation is
  measured, and the brief's whole framing is that friction is the enemy. It is
  also the first thing to replace before this touches real student data (§7).
- **Classes and rosters.** A teacher runs one assignment to try the product. Roster
  management is what you build once they come back a third time.
- **Multi-page or photo-upload submissions.** One whiteboard per problem keeps the
  grading prompt simple and the failure modes few. Photo upload is the obvious next
  increment and the grader already takes any image data URL.
- **Real-time feedback.** Off by design — it is what distinguishes the growth
  product from the main Goblins experience.
- **An accuracy harness,** at first. It was the biggest honest gap; it has since
  been built on synthetic answers ([`ACCURACY.md`](ACCURACY.md)), and teacher-scored
  real work is what is still missing (§6).

---

## 2. The queue is a table

`submissions` *is* the work queue. Workers claim rows with
`SELECT … FOR UPDATE SKIP LOCKED`, take a time-boxed lease, and update the same row
with the result.

**Why not Redis, SQS, or QStash.** The grading path already needs Postgres for the
submission itself. Putting the queue elsewhere means a submission can be "done" in
one system and "queued" in the other, and that inconsistency is the bug you find at
3pm on testing day. One table means claiming a job and recording its result are the
same transaction. It is also one less service to provision, which matters for a
reviewer who has to actually deploy this.

**What it buys**

- A worker that dies mid-grade loses nothing: its lease expires and the row becomes
  claimable again. Tested against real Postgres, and in load run E.
- Retry state, attempt count, error text, and timings live next to the submission,
  so the teacher UI showing "needs review" and the load test computing p95 read the
  same rows.
- Back-pressure is visible as a number (`oldestPendingMs`) rather than inferred.
- **A concurrency ceiling that actually holds.** `WORKER_CONCURRENCY` bounds one
  drain, which on serverless bounds nothing — a spike can start a drain per
  instance and the model provider sees the product. `MAX_GLOBAL_IN_FLIGHT` is
  enforced where all workers meet: the claim counts live leases under a short
  advisory lock and refuses to exceed the ceiling. It is the real cost and
  rate-limit dial, and the one number capacity planning comes down to
  ([`LOAD-RESULTS.md`](LOAD-RESULTS.md) §3).
- Retry backoff belongs to the *job* (a "not before" on the row), not to a worker
  slot, so one struggling submission never slows the healthy ones behind it.

**Where it breaks.** `SKIP LOCKED` is fine into the thousands of jobs per minute —
a soak pushed 20,000 through in under 20 seconds — far past a classroom. It stops
being right when (a) you want fan-out to several independent consumers of the same
event, (b) you need scheduling richer than a per-job delay, or (c) the queue write
volume starts competing with read traffic on the same primary. At that point the
move is a real broker, keeping this table as the record of truth.

---

## 3. Grading is asynchronous; rubric generation is not

`POST /api/submissions` validates, inserts one row, returns `202`. It never calls
the model. A spike of thirty submissions becomes thirty fast inserts, and the
expensive work drains behind the queue.

This is why the load test measures **two** numbers separately — accept latency and
submit-to-score. If accept degrades, the database or platform is the problem; if
only end-to-end degrades, grading throughput is. One blended number would hide
which. (In every run so far it has been the second: accept p95 never left the low
hundreds of milliseconds.)

Rubric generation went the other way: synchronous, in the request. A teacher is
sitting there waiting, it happens once per assignment rather than once per
submission, and a few seconds with a spinner beats building a second async flow
plus the UI to poll it. Different constraints, different answer.

---

## 4. One switch decides whether a deployment spends money

`GRADER_MODE=real|mock`. Everything downstream — queue, retries, worker, metrics,
report UI — is identical in both modes. The load test exercises the real pipeline,
not a parallel fake of it.

The mock is **not** a stub that returns instantly. It replays a measured latency
distribution and failure mix, so a spike behaves the way it will in production:
same queue waits, same timeouts, same retries, at zero cost.
`scripts/calibrate.ts` spends a few cents once on ~20 real calls, records the
percentiles to `db/latency-profile.json`, and the mock replays them from then on.

Two rules keep the mock honest, both learned from running it:

- **It must fail the way the real client fails.** Each simulated fault is
  classified (retry / give up) exactly as `real.ts` classifies the real one. The
  first version got one wrong and the failure-rate check was measuring a fiction.
- **Its default must not be flattering.** Uncalibrated, it uses a pessimistic
  profile and injects failures, and a test asserts that it does. Calibrated, its
  failure rates never drop below that default: the first real calibration saw
  0 failures in 20 calls, which would otherwise have switched failure injection off.

This is the direct answer to the brief's *"can we even test that without torching
our model budget?"* — and `load/run.mjs` **refuses to run** against a `real`
deployment (exit 3) so it cannot happen by accident at 1am.

What the mock deliberately does *not* model: token cost, and accuracy. Both are §6.

---

## 5. Getting a drain started, on a platform with no background process

On Vercel nothing runs between requests, so something has to start each drain —
and the queue is only as reliable as that something. The first design was "nudge
on submit, with a per-minute cron as the safety net". It was wrong twice over:

- **Vercel's Hobby plan rejects any cron more frequent than daily, at deploy
  time**, and documents cron delivery as best-effort on every plan. A safety net
  that fails the build is not one.
- **The first burst test stranded a third of a class.** A drain stops at its time
  budget; once the burst was over nothing started another, and 51 of 150
  submissions were still queued five minutes later.

What replaced it is four layers, each covering the one before:

1. **submit** — the submission route nudges, inside `after()` so the platform does
   not freeze the function mid-request;
2. **chain** — a drain that runs out of time with work still queued nudges its own
   successor;
3. **recover** — a status poll that finds its job stale (queued > 5s, or held by
   a dead worker) re-nudges. The student waiting for a score is the watchdog for
   that score; the teacher's dashboard does the same for their class;
4. **cron** — a daily sweep for work nobody is watching.

A job can now only sit un-nudged while nobody at all is looking at it. Load run D1
turns layer 1 off completely: everything is still graded, about four seconds
slower. Over-triggering is safe by construction — an extra drain finds nothing to
claim, and the global ceiling means more drains never means more model calls. A drain
that finds the ceiling already full leaves at once, without starting a
successor (the drains at the ceiling hand off themselves); it used to poll for
its whole budget, holding an instance and a database connection to do nothing.
The nudge does wait for its drain to finish, on purpose: that wait is what
limits each instance to two drains. A version that answered at once started
311 drains for 150 submissions and tripled the wait for a grade
([`LOAD-RESULTS.md`](LOAD-RESULTS.md)).

**The always-on alternative.** `npm run worker` is the same `drain()` in a loop: no
cold starts, a warm pool, no nudging at all. It is strictly better for grading and
is the move as soon as volume justifies a second service. Serverless ships here
because it deploys with the app in one command, which is what the brief asks for.

**Timeouts are part of the latency budget.** The per-call timeout (20s) sits well
inside the end-to-end p99 budget (45s) so that a hung call can time out, back off,
and be retried in time. It started at 45s; a load run showed one student waiting
over a minute.

---

## 5b. Learning the teacher's style, without training anything

Teachers disagree with each other about partial credit far more than with a
sensible grader, so a grader tuned to "the conventions most teachers use" will
always be wrong for some teacher. The override already captured each
disagreement; the cheap step was to use it.

- **Prompt-time, not fine-tuning.** A correction is stored with the override
  (what the grader read, what it gave, the teacher's score and reason) and shown
  to later grades in the same class. It works from the first correction, costs
  ~120 tokens each, and is undone by unticking a box. Fine-tuning per teacher
  would need hundreds of examples, a training pipeline, and a model per class.
- **The model classifies; code does the arithmetic.** The model only decides
  whether a correction applies. Measured on the dev split, a model that named
  the right correction then gave its habitual total about a third of the time,
  so when one applies, code sets the teacher's total. Same principle as
  clamping (§1): never trust the model's arithmetic.
- **Grading and matching are separate calls.** With the corrections in the
  grading prompt, answers no correction was about still drifted (work that
  stopped partway scored 6–7, not 4–5). Now the grade never sees the
  corrections, and three independent matcher calls run beside it, with their
  own short instructions (the grading conventions made the matcher read a
  teacher's rule through them) and one question: would this teacher give this
  answer the same mark? A correction applies only if two of three say so. No
  slower (parallel); about $0.006 a grade instead of $0.0016, only in classes
  with corrections.
- **Scoped to one assignment**, because there is no teacher identity to scope it
  further, and a rule for one class is not necessarily a rule for every class.
- **Re-marking is explicit and low-priority.** Grades already given stay until
  the teacher asks; re-marks queue behind live submissions, only re-grade what
  was marked before the latest correction, and restore the old grade if they
  fail. A teacher fixing marks mid-lesson must never slow down a student.
- **Students never see whose correction applied** (the feedback they receive is
  filtered), only that the grade followed their teacher's marking.

Measured on problems never used for tuning: 3% → 100% graded the teacher's way,
100% from a single correction, other answers unaffected (99%, the same as with no
corrections) ([`ACCURACY.md`](ACCURACY.md#learning-a-teachers-style-added-2026-12-17)).

---

## 6. What is not proven

Stated plainly, because a take-home that overclaims is worse than one with gaps.
[`VERIFICATION.md`](VERIFICATION.md) has the full list; these are the ones that
bear on decisions.

- **It was built where it could not run.** The sandbox it was written in could
  reach neither npm nor the gateway. It has since been deployed (Vercel Hobby,
  Neon, real model) and load-tested there with real grading; see the load
  bullet below.
- **Accuracy is measured on synthetic work, not yet on real children's.** The
  harness in [`ACCURACY.md`](ACCURACY.md) grades 360 rendered whiteboard answers
  (30 problems × 12 kinds of mistake), labelled with the range of scores a teacher
  would accept: 20 problems for tuning, 10 written afterwards for the final score.
  It changed the model (`gpt-4o-mini` → `gemini-3.5-flash-lite`, at a fifth of
  the cost) and the instructions (read the work first; then write down the
  checks before awarding marks): 84% → 99% within range on the unseen problems. What it
  cannot show is how the grader does on real trackpad handwriting, against real
  teachers' marks. That needs a set of scanned, teacher-scored answers, and is
  still the first thing to build next. The teacher override (§1) is what makes
  shipping before then defensible, and its records are the start of that dataset.
- **Load beyond one class is not inside budget on Vercel Hobby.** With the real
  model on the live deployment, one class passes everything (a testing day,
  and every student submitting at once: accept p95 0.25–0.46s, graded p95 under
  5s, 97–99% of grades in range). Five classes in the same ten seconds grade
  everything (p95 7s) but accept p95 is 1.1s against 0.8s: the platform starting
  instances while grading runs ([`LOAD-RESULTS.md`](LOAD-RESULTS.md)).
- **Cost is measured, not capped.** Each real grade stores the gateway-reported
  cost, `/api/metrics` sums it ($0.00118 a grade under load), and the load test
  reports it per run. Nothing yet stops a class spending more than planned (§7).
- **Images live in Postgres.** A 150KB PNG per submission is fine for a class and
  wrong for a district — it bloats the table the queue reads from. Blob storage with
  a URL in the row is the fix; the grader already takes any image URL.
- **No rate limiting on submissions.** A bored student holding down Submit is a
  cost-amplification bug. `ON CONFLICT` bounds it to one row per student per
  problem, but each re-submit still buys a model call.
- **Students are identified by a typed name.** Two children called Sam M would
  share a record, and anyone can resume as a classmate by typing their name. Fine
  for a trial in one room; a per-student PIN or roster before anything more.
- **Learning has a known live miss.** One correction on "17 copied as 71" is
  not applied to "26 copied as 62": the matcher splits hairs over the form of
  the slip. Fixes that cured it broke other matches, so the safer behaviour
  shipped: a missed match leaves the grade it would have had anyway.
- **Teacher-style learning is measured against a simulated teacher.** The three
  house rules were written by the developer; real teachers' corrections are less
  consistent and sometimes contradict each other, and the grader has no way yet
  to notice two corrections that disagree.
- **The teacher link is a bearer token in a URL.** It leaks through shared screens,
  browser history, and copy-paste. Real auth before real student data.

---

## 7. If this were going to production

In order:

1. Accuracy on real work (§6): scanned, teacher-scored answers run through the
   existing harness. Nothing else can be prioritised honestly without it.
2. Teacher auth and proper student identity, with data handling reviewed against
   FERPA/COPPA.
3. Images to blob storage.
4. Rate limiting and a per-assignment grading budget cap (cost is already
   summed in `/api/metrics`).
5. Pre-warmed or always-on compute, if several classes will submit at once.
6. Always-on worker once sustained volume justifies it.

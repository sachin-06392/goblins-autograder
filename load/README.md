# Load testing the grading pipeline

The brief asks for three things. This is where each one lives.

| Asked for | Where it is |
| --- | --- |
| push a realistic testing-day load and see where it slows down or breaks | `node load/run.mjs --shape testing-day` |
| run that test repeatedly and cheaply | `GRADER_MODE=mock` + `db/latency-profile.json` — zero model spend per run |
| trust the results enough to make a ship / no-ship call | `load/thresholds.json` + a `SHIP` / `NO-SHIP` verdict and a non-zero exit code |

## Running it

```bash
# against a local app (two terminals: `npm run dev`, then this)
npm run load

# against a deployed app
node load/run.mjs --url https://your-app.vercel.app --secret "$WORKER_SECRET"

# find the breaking point instead of simulating a class
node load/run.mjs --shape burst --students 150 --problems 4
```

Flags: `--url --secret --students --problems --shape --window --settle --label --keep-fixture --quiet`,
and for real-model runs `--real --max-spend <usd>` (see below).

`npm run load` is the same thing against `http://localhost:3000`.

Each run writes `load/results/<label>.json` and exits `0` on SHIP, `1` on NO-SHIP,
`2` on an operational problem (target down, fixture failed), `3` if the target is
in `real` mode.

## The three load shapes

- **`testing-day`** (default) — the shape the brief describes. Students start over
  the first ~90 seconds, then work through problems at their own pace with
  lognormal think time. The result is a hard spike as the class submits problem 1,
  then progressively flatter spikes as they spread out. The first spike is the one
  that matters, and it emerges from the model rather than being hand-written.
- **`burst`** — every student submits every problem at t=0. Not realistic; it is
  the breaking-point probe. Use it to find where the pipeline actually falls over.
- **`ramp`** — linear arrival over the window. Useful for finding the throughput
  ceiling, because the point where queue depth starts growing monotonically is the
  point where arrival rate overtook service rate.

## Why it refuses to run against `GRADER_MODE=real`

A 30×5 test is 150 model calls. Repeated across a tuning session that is thousands
of calls and a real bill, which is the exact failure the brief is pointing at. So
the harness checks `/api/metrics` first and **exits 3** if the target is live.

To make the mock faithful rather than fictional, `scripts/calibrate.ts` makes ~20
real calls once, records the latency percentiles and failure mix to
`db/latency-profile.json`, and the mock replays that distribution. Failure rates
are floored at the uncalibrated defaults (the raw counts are kept under
`observed`), because twenty calls that see no failures cannot show the rate is zero. Calibrate when
the model, prompt, or image size changes; load-test freely in between.

```bash
GRADER_MODE=real npx tsx scripts/calibrate.ts --samples 20
```

### Measuring the real model under load, on purpose

```bash
node load/run.mjs --url https://<app> --secret $WORKER_SECRET --real --max-spend 0.30
```

`--real` runs against a deployment in `real` mode only with `--max-spend`, and
refuses if a pessimistic estimate (every submission graded, one in ten twice,
at $0.0016 a grade) is over it. A real run submits real work: the first
`--problems` problems of the accuracy set with their rubrics, and for each
submission a rendered student answer to that problem
(`scripts/accuracy/images`). So the report also says how many grades landed in
the range a teacher would accept (`accuracyUnderLoad`) and what the run cost
(`cost`, from `/api/metrics`). Results: [`docs/LOAD-RESULTS.md`](../docs/LOAD-RESULTS.md).

## What gets measured, and why these two numbers are separate

- **accept latency** — HTTP POST to 202. The handler validates and inserts one row;
  it never calls the model. If this degrades, the problem is the database, the
  connection pool, or the platform.
- **end-to-end** — submit until *the student's own status poll first sees a
  score*. Each simulated student polls exactly like the real page does (1s rising
  to 2s, then 4s after 20s), for two reasons: those polls are real read traffic
  the database carries during the spike, and it is the only honest definition of
  how long a child waited. It is measured entirely on the load generator's clock —
  a server timestamp is never subtracted from a client one.

Keeping them apart is what turns a red test into a diagnosis instead of a mystery.
The report also carries a server-side breakdown (queue wait vs. grade time), scoped
to the run's own class via `/api/metrics?assignmentId=…`, so a test on a shared
deployment reads back only itself.

## Breaking it on purpose

A green run on a healthy system says little. These switches exist so the failure
paths get run rather than assumed (set them on the *server* under test, never in
production):

| To simulate | Set | Expect |
| --- | --- | --- |
| every submit-time nudge lost | `FAULT_DROP_SUBMIT_NUDGE=1` | all graded; ~4s slower, via poll-driven recovery |
| a hostile model provider | `LATENCY_PROFILE_PATH` → a profile with high `transientFailureRate` / `timeoutRate` | retries absorb it; failure rate stays under budget |
| a worker crash | run `npm run worker` with `DISABLE_WORKER_KICK=1` on the server, kill it mid-run, start another | all graded; orphaned jobs wait one lease |
| an undersized deployment | lower `MAX_GLOBAL_IN_FLIGHT` | nothing dropped; end-to-end blows the budget |

Results from all four are in [`docs/LOAD-RESULTS.md`](../docs/LOAD-RESULTS.md).

## Reading a NO-SHIP

| Symptom | Likely cause | First thing to try |
| --- | --- | --- |
| accept p95 high, end-to-end fine | pool exhaustion or cold starts | raise `POOL_MAX`, check instance count |
| accept fine, end-to-end high, server queue wait high | not enough grading throughput | raise `MAX_GLOBAL_IN_FLIGHT` (and `WORKER_CONCURRENCY`) |
| accept fine, end-to-end high, queue wait *low* | the model itself is slow | a faster model; nothing in this pipeline will help |
| end-to-end ~5s worse than usual across the board | submit-time nudges are not arriving | check `WORKER_SECRET` matches everywhere; check `after()` |
| `stuck` > 0 | nothing is draining at all | server log for a 401 on `/api/worker`; `LEASE_SECONDS` vs `GRADE_TIMEOUT_MS` |
| failure rate above budget, retries high | upstream rate limiting | *lower* `MAX_GLOBAL_IN_FLIGHT`; it is the rate-limit dial |

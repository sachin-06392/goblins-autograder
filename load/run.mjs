#!/usr/bin/env node
/**
 * Testing-day load test for the grading pipeline.
 *
 * Why this and not k6/Artillery: the thing we need to measure is not HTTP
 * throughput, it is *time from a student pressing Submit to a score on their
 * screen* -- which spans an async queue and only resolves by polling. Expressing
 * that in a k6 script means bolting a polling loop onto a tool built for
 * request/response anyway, and k6 is one more binary to install in CI. Node is
 * already a dependency of this repo, so `npm run load` works anywhere the app
 * builds, with nothing to install. A k6 script for the pure-HTTP accept path
 * lives in load/k6-accept.js for anyone who wants the comparison.
 *
 * Usage:
 *   node load/run.mjs --url http://localhost:3000 --students 30 --problems 5
 *   node load/run.mjs --url https://... --shape burst --students 120
 *
 * Exit code is 0 when every threshold in load/thresholds.json passes, 1 when any
 * fails -- so this is usable as a ship/no-ship gate in CI, not just a report.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Only run when invoked directly, so the pure pieces (schedule model, stats)
// can be imported and unit-tested without firing a load test as a side effect.
const IS_MAIN =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

// ---------------------------------------------------------------- args

function parseArgs(argv) {
  const out = {
    url: process.env.LOAD_URL ?? "http://localhost:3000",
    secret: process.env.WORKER_SECRET ?? "dev-worker-secret",
    students: 30,
    problems: 5,
    shape: "testing-day", // testing-day | burst | ramp
    windowSec: 300, // how long the class takes to work through the assignment
    settleTimeoutSec: 240, // how long we wait for the queue to drain afterwards
    label: null,
    keepFixture: false,
    quiet: false,
    // Real-model runs: off unless asked for, and then only under a spend ceiling.
    real: false,
    maxSpend: null,
    images: null,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case "--url": out.url = next(); break;
      case "--secret": out.secret = next(); break;
      case "--students": out.students = Number(next()); break;
      case "--problems": out.problems = Number(next()); break;
      case "--shape": out.shape = next(); break;
      case "--window": out.windowSec = Number(next()); break;
      case "--settle": out.settleTimeoutSec = Number(next()); break;
      case "--label": out.label = next(); break;
      case "--keep-fixture": out.keepFixture = true; break;
      case "--quiet": out.quiet = true; break;
      case "--real": out.real = true; break;
      case "--max-spend": out.maxSpend = Number(next()); break;
      case "--images": out.images = next(); break;
      case "--help":
        console.log(fs.readFileSync(path.join(HERE, "README.md"), "utf8"));
        process.exit(0);
        break;
      default:
        console.error(`unknown flag: ${a}`);
        process.exit(2);
    }
  }
  out.url = out.url.replace(/\/$/, "");
  out.label = out.label ?? `loadtest-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  return out;
}

// When imported (tests), skip argv entirely -- an unknown flag from the test
// runner must not exit the process.
const args = IS_MAIN ? parseArgs(process.argv) : parseArgs(["node", "run.mjs"]);
const log = (...m) => { if (!args.quiet) console.log(...m); };

// ---------------------------------------------------------------- helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function quantile(sorted, q) {
  if (sorted.length === 0) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
}

function stats(values) {
  const s = [...values].sort((a, b) => a - b);
  return {
    n: s.length,
    min: s[0] ?? null,
    p50: quantile(s, 0.5),
    p95: quantile(s, 0.95),
    p99: quantile(s, 0.99),
    max: s[s.length - 1] ?? null,
    mean: s.length ? Math.round(s.reduce((a, b) => a + b, 0) / s.length) : null,
  };
}

/** Box-Muller -> lognormal. Think time between problems is right-skewed: most
 *  students take about the same time, a few take much longer. */
function lognormal(medianMs, sigma = 0.55) {
  const u1 = Math.random() || 1e-9;
  const u2 = Math.random();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return Math.max(250, Math.round(medianMs * Math.exp(sigma * z)));
}

// A small, valid 8x8 PNG. Real whiteboard submissions are ~100-400KB; we pad to
// a realistic size so the request body, JSON parse and database write all feel
// production-shaped rather than testing a 100-byte happy path.
const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAJUlEQVR42mNgYGD4z0AswK" +
  "aAGJ1EmzBqwKgBowaMGjBqwKgBAIzOBQWh3n1CAAAAAElFTkSuQmCC";

function syntheticImage(padBytes) {
  // Padding rides in an unused query-ish suffix on the data URL's base64 body.
  // The server only checks the prefix and the length, so this exercises the
  // real size limits without needing a canvas in Node.
  const pad = "A".repeat(Math.max(0, padBytes));
  return `data:image/png;base64,${TINY_PNG}${pad}`;
}

function parseServerTiming(header) {
  const out = {};
  for (const part of (header ?? "").split(",")) {
    const [name, ...params] = part.trim().split(";");
    if (!name) continue;
    const dur = params.map((x) => x.trim()).find((x) => x.startsWith("dur="));
    out[name] = dur ? Number(dur.slice(4)) : true;
  }
  return out;
}

async function jsonFetch(url, init = {}, timeoutMs = 30_000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 400) }; }
    return { ok: res.ok, status: res.status, body, timing: res.headers.get("server-timing") };
  } finally {
    clearTimeout(t);
  }
}

// ---------------------------------------------------------------- arrivals

/**
 * Build the submission schedule.
 *
 * "testing-day" is the shape the brief describes: a class starts within a few
 * minutes of each other and works through the problems at their own pace. The
 * result is not a flat arrival rate -- it is a big spike as everyone submits
 * problem 1, then progressively smeared-out spikes as the class spreads apart.
 * That first spike is the interesting one and it falls out of the model rather
 * than being hand-written.
 */
function buildSchedule({ students, problemIds, shape, windowSec }) {
  const arrivals = [];
  const perProblemMedian = (windowSec * 1000) / Math.max(1, problemIds.length) * 0.7;

  for (let s = 0; s < students.length; s++) {
    let t;
    if (shape === "burst") {
      t = 0; // everyone submits everything at once: the breaking-point probe
    } else if (shape === "ramp") {
      t = (s / students.length) * windowSec * 1000;
    } else {
      // testing-day: class starts over the first ~90s (settling down, logging in)
      t = Math.random() * 90_000;
    }

    for (let p = 0; p < problemIds.length; p++) {
      arrivals.push({ at: Math.round(t), studentIdx: s, problemIdx: p });
      if (shape === "burst") continue;
      t += lognormal(perProblemMedian);
    }
  }

  arrivals.sort((a, b) => a.at - b.at);
  return arrivals;
}

/** Peak arrivals in any 10s bucket -- the number that actually sizes the queue. */
function peakRate(arrivals, bucketMs = 10_000) {
  const buckets = new Map();
  for (const a of arrivals) {
    const k = Math.floor(a.at / bucketMs);
    buckets.set(k, (buckets.get(k) ?? 0) + 1);
  }
  const peak = Math.max(0, ...buckets.values());
  return { peakPerBucket: peak, bucketMs, peakPerSec: +(peak / (bucketMs / 1000)).toFixed(2) };
}

// ---------------------------------------------------------------- run

async function main() {
  log(`\n  Goblins grading pipeline — load test`);
  log(`  target: ${args.url}`);
  log(`  shape:  ${args.shape} · ${args.students} students × ${args.problems} problems\n`);

  // --- preflight: is the target alive, and is it going to cost money?
  const health = await jsonFetch(`${args.url}/api/metrics?since=60`);
  if (!health.ok) {
    console.error(`  target is not responding to /api/metrics (HTTP ${health.status}).`);
    console.error(`  is the app running, and is --url right?`);
    process.exit(2);
  }
  const mode = health.body?.mode ?? "unknown";
  log(`  grader mode: ${mode}`);
  // A real-model run must be asked for by name, with a spend ceiling, and is
  // refused if the estimate exceeds it. The estimate is deliberately pessimistic:
  // the measured cost of a grade, plus margin, times every submission graded
  // once and a retry for 1 in 10.
  const COST_PER_GRADE_ESTIMATE = 0.0016; // measured $0.0012 (docs/ACCURACY.md) + margin
  if (mode === "real" && args.real) {
    const estimate = args.students * args.problems * 1.1 * COST_PER_GRADE_ESTIMATE;
    if (!(args.maxSpend > 0) || estimate > args.maxSpend) {
      console.error(
        `\n  REFUSING TO RUN: a real-model run needs --max-spend, at least the estimate ($${estimate.toFixed(2)}` +
          ` for ${args.students * args.problems} grades). Got ${args.maxSpend ?? "none"}.\n`,
      );
      process.exit(3);
    }
    log(`  REAL MODEL: ~${args.students * args.problems} live grades, estimated $${estimate.toFixed(2)} (ceiling $${args.maxSpend})`);
  } else if (mode === "real") {
    const calls = args.students * args.problems;
    console.error(
      `\n  REFUSING TO RUN: the target is in GRADER_MODE=real.\n` +
        `  This test would make ~${calls} live model calls and bill them to the gateway.\n` +
        `  Set GRADER_MODE=mock on the deployment under test, or pass --real --max-spend <usd>\n` +
        `  to measure the real model under load on purpose.\n`,
    );
    process.exit(3);
  }

  // --- real work, for real-model runs
  //
  // A real model cannot grade a padded 8x8 PNG, and grading real whiteboards
  // against placeholder problems would measure nothing useful. So a --real run
  // uses the accuracy set (scripts/accuracy): real problems with their rubrics,
  // and for each submission a rendered student answer to *that* problem, of a
  // kind chosen by student. Every grade can then be checked against its label,
  // which turns the load test into "does accuracy hold during a spike?" too.
  let accuracy = null;
  if (args.real || args.images) {
    const ds = await import(pathToFileURL(path.join(HERE, "..", "scripts", "accuracy", "dataset.mjs")).href);
    if (args.problems > ds.PROBLEMS.length) {
      console.error(`  --problems is at most ${ds.PROBLEMS.length} with real work`);
      process.exit(2);
    }
    const dir = args.images ?? path.join(HERE, "..", "scripts", "accuracy", "images");
    const items = new Map(ds.items().map((i) => [i.id, i]));
    const KINDS = Object.keys(ds.MARKING);
    accuracy = {
      dir,
      items,
      problemSet: ds.PROBLEMS.slice(0, args.problems).map((p) => ({ prompt: p.prompt, answerKey: p.key, rubric: ds.rubricFor(p) })),
      itemFor: (studentIdx, problemIdx) =>
        `p${String(problemIdx + 1).padStart(2, "0")}-${KINDS[(studentIdx + problemIdx) % KINDS.length]}`,
      cache: new Map(),
      image(id) {
        if (!this.cache.has(id)) {
          this.cache.set(id, `data:image/png;base64,${fs.readFileSync(path.join(dir, `${id}.png`)).toString("base64")}`);
        }
        return this.cache.get(id);
      },
      graded: [], // { id, score }
    };
  }

  // --- provision a class
  const fixture = await jsonFetch(`${args.url}/api/admin/fixture`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-worker-secret": args.secret },
    body: JSON.stringify({
      students: args.students,
      problems: args.problems,
      label: args.label,
      problemSet: accuracy?.problemSet,
    }),
  }, 60_000);

  if (!fixture.ok) {
    console.error(`  could not create fixture (HTTP ${fixture.status}):`, fixture.body);
    process.exit(2);
  }
  const { problemIds, students, teacherToken, assignmentId } = fixture.body;
  // Every metrics read below is scoped to this run's own class, so the verdict
  // is not polluted by (or blamed on) whatever else the deployment is doing.
  const metricsUrl = (since) =>
    `${args.url}/api/metrics?since=${since}&assignmentId=${encodeURIComponent(assignmentId)}`;
  log(`  fixture ready: ${students.length} students, ${problemIds.length} problems`);

  const arrivals = buildSchedule({
    students,
    problemIds,
    shape: args.shape,
    windowSec: args.windowSec,
  });
  const peak = peakRate(arrivals);
  log(`  schedule: ${arrivals.length} submissions, peak ${peak.peakPerBucket}/10s (${peak.peakPerSec}/s)\n`);

  // --- fire
  //
  // Each simulated student behaves like the real client: submit, then poll
  // their own submission (1s rising to 2s, then 4s after 20s) until a score comes back. That
  // matters twice over. The polls are real read traffic the database has to
  // carry *during* the spike, so leaving them out flatters the system; and the
  // moment a poll first sees a score is the only honest definition of "how long
  // did the student wait" -- measured entirely on one clock, ours.
  const t0 = Date.now();
  const accepted = [];   // accept latency, ms
  const acceptServer = []; // { app, db, cold, client } from Server-Timing
  const rejected = [];   // { status, body }
  const settled = [];    // { status, observedMs, serverMs }
  const outcomes = { graded: 0, failed: 0, stuck: 0 };
  let hardDeadline = Infinity; // set once the last submission is sent
  let polls = 0;

  async function pollUntilDone(id, sentAt, acceptMs, itemId) {
    let delay = 1000;
    for (;;) {
      await sleep(delay);
      if (Date.now() > hardDeadline) { outcomes.stuck++; return; }
      let row = null;
      try {
        polls++;
        row = (await jsonFetch(`${args.url}/api/submissions?id=${id}`, {}, 15_000)).body;
      } catch { /* a dropped poll is not a failure; the student's tab just retries */ }
      if (row?.status === "graded" || row?.status === "failed") {
        outcomes[row.status]++;
        if (itemId && row.status === "graded") accuracy.graded.push({ id: itemId, score: Number(row.score) });
        const created = row.created_at ? new Date(row.created_at).getTime() : null;
        const finished = row.finished_at ? new Date(row.finished_at).getTime() : null;
        settled.push({
          status: row.status,
          observedMs: Date.now() - sentAt,
          // Server-side view, for diagnosis: both timestamps come from the
          // database clock, so no client/server skew can leak in.
          serverMs: created !== null && finished !== null ? acceptMs + (finished - created) : null,
        });
        return;
      }
      // Same cadence as components/StudentFlow.tsx -- keep the two in step.
      delay = Date.now() - sentAt < 20_000 ? Math.min(2000, Math.round(delay * 1.35)) : 4000;
    }
  }

  const sends = [];
  const pollers = [];
  for (const a of arrivals) {
    const wait = a.at - (Date.now() - t0);
    if (wait > 0) await sleep(wait);

    const student = students[a.studentIdx];
    const problemId = problemIds[a.problemIdx];
    const itemId = accuracy ? accuracy.itemFor(a.studentIdx, a.problemIdx) : null;
    const body = JSON.stringify({
      problemId,
      // Real rendered work when grading for real; otherwise ~140KB of padding,
      // the size of a typical whiteboard, which the mock never looks inside.
      imageDataUrl: accuracy ? accuracy.image(itemId) : syntheticImage(140_000),
      workText: null,
    });

    const sentAt = Date.now();
    const p = jsonFetch(`${args.url}/api/submissions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-student-token": student.token },
      body,
    }).then((res) => {
      if (res.ok && res.body?.submissionId) {
        const acceptMs = Date.now() - sentAt;
        accepted.push(acceptMs);
        // The server's own account of the request (app/api/submissions): time
        // in the handler, time in the database, and whether it was the first
        // request this server instance served. Accept latency minus handler
        // time is network, upload and platform routing.
        const st = parseServerTiming(res.timing);
        if (st.app !== undefined) acceptServer.push({ app: st.app, db: st.db, cold: st.cold, client: acceptMs });
        pollers.push(pollUntilDone(res.body.submissionId, sentAt, acceptMs, itemId));
      } else {
        rejected.push({ status: res.status, body: res.body });
      }
    }).catch((err) => {
      rejected.push({ status: 0, body: { error: String(err?.message ?? err) } });
    });

    sends.push(p);
    // Bound concurrency of the *generator* so the load tool is never the
    // bottleneck being measured.
    if (sends.length >= 64) {
      await Promise.all(sends.splice(0, sends.length));
    }
  }
  await Promise.all(sends);
  const submitElapsed = Date.now() - t0;
  hardDeadline = Date.now() + args.settleTimeoutSec * 1000;
  log(`  all ${arrivals.length} submissions sent in ${(submitElapsed / 1000).toFixed(1)}s ` +
      `(${accepted.length} accepted, ${rejected.length} rejected)`);

  // --- wait for every student to see a result, reporting as it goes
  log(`\n  draining…`);
  let done = false;
  const allPolled = Promise.all(pollers).then(() => { done = true; });
  while (!done) {
    await Promise.race([allPolled, sleep(5000)]);
    if (done) break;
    const m = await jsonFetch(metricsUrl(3600)).catch(() => null);
    const q = m?.body?.queue;
    log(`    waiting on ${accepted.length - settled.length - outcomes.stuck}  ` +
        `queued=${q?.queued ?? "?"} grading=${q?.grading ?? "?"} oldest=${q?.oldestPendingMs ?? 0}ms`);
  }
  const drained = outcomes.stuck === 0;
  if (!drained) log(`    ${outcomes.stuck} still unfinished after ${args.settleTimeoutSec}s — recording as stuck.`);

  const endToEnd = settled.filter((x) => x.status === "graded").map((x) => x.observedMs);
  const serverSide = settled.filter((x) => x.serverMs !== null && x.status === "graded").map((x) => x.serverMs);
  const server = (await jsonFetch(metricsUrl(3600))).body;

  // --- verdict
  const thresholds = JSON.parse(
    fs.readFileSync(path.join(HERE, "thresholds.json"), "utf8"),
  );
  const acceptStats = stats(accepted);
  const acceptBreakdown = acceptServer.length
    ? {
        handlerMs: stats(acceptServer.map((x) => x.app)),
        dbMs: stats(acceptServer.map((x) => x.db)),
        coldStarts: acceptServer.filter((x) => x.cold).length,
        // client-measured accept on requests that hit a warm vs a fresh instance
        warmClientMs: stats(acceptServer.filter((x) => !x.cold).map((x) => x.client)),
        coldClientMs: stats(acceptServer.filter((x) => x.cold).map((x) => x.client)),
      }
    : null;
  const e2eStats = stats(endToEnd);
  const serverStats = stats(serverSide);
  const finishedCount = outcomes.graded + outcomes.failed;
  const failureRate = finishedCount > 0 ? outcomes.failed / finishedCount : 0;

  // Accuracy under load (real runs): each grade against its label's range.
  // Informational, not a ship check: the accuracy budget lives in the accuracy
  // harness, and a load test grades too few of each kind to judge it alone.
  let accuracyUnderLoad = null;
  if (accuracy?.graded.length && mode === "real") {
    const rows = accuracy.graded.map((g) => {
      const it = accuracy.items.get(g.id);
      return { ...g, kind: it.kind, inRange: g.score >= it.range[0] && g.score <= it.range[1] };
    });
    accuracyUnderLoad = {
      graded: rows.length,
      inRange: +(rows.filter((r) => r.inRange).length / rows.length).toFixed(3),
      misses: rows.filter((r) => !r.inRange).map((r) => ({ id: r.id, score: r.score, range: accuracy.items.get(r.id).range })),
    };
  }

  const checks = [
    {
      name: "accept p95 under budget",
      detail: "a student pressing Submit must get an immediate ack",
      actual: acceptStats.p95,
      budget: thresholds.acceptP95Ms,
      pass: acceptStats.p95 !== null && acceptStats.p95 <= thresholds.acceptP95Ms,
      unit: "ms",
    },
    {
      name: "end-to-end p95 under budget",
      detail: "submit -> the student's own poll sees a score; what they actually feel",
      actual: e2eStats.p95,
      budget: thresholds.endToEndP95Ms,
      pass: e2eStats.p95 !== null && e2eStats.p95 <= thresholds.endToEndP95Ms,
      unit: "ms",
    },
    {
      name: "end-to-end p99 under budget",
      detail: "the unluckiest student in the class",
      actual: e2eStats.p99,
      budget: thresholds.endToEndP99Ms,
      pass: e2eStats.p99 !== null && e2eStats.p99 <= thresholds.endToEndP99Ms,
      unit: "ms",
    },
    {
      name: "no submissions dropped",
      detail: "every accepted submission must reach a terminal state",
      actual: outcomes.stuck,
      budget: 0,
      pass: outcomes.stuck === 0 && drained,
      unit: "stuck",
    },
    {
      name: "submission accept errors under budget",
      detail: "HTTP-level rejections during the spike",
      actual: rejected.length,
      budget: Math.ceil(arrivals.length * thresholds.maxAcceptErrorRate),
      pass: rejected.length <= Math.ceil(arrivals.length * thresholds.maxAcceptErrorRate),
      unit: "requests",
    },
    {
      name: "grading failure rate under budget",
      detail: "submissions that exhausted retries and need manual review",
      actual: +(failureRate * 100).toFixed(2),
      budget: +(thresholds.maxFailureRate * 100).toFixed(2),
      pass: failureRate <= thresholds.maxFailureRate,
      unit: "%",
    },
  ];

  const verdict = checks.every((c) => c.pass) ? "SHIP" : "NO-SHIP";

  // --- report
  const report = {
    label: args.label,
    verdict,
    ranAt: new Date().toISOString(),
    target: args.url,
    graderMode: mode,
    config: {
      shape: args.shape,
      students: args.students,
      problems: args.problems,
      windowSec: args.windowSec,
      submissions: arrivals.length,
      peak,
      serverConfig: server?.config ?? null,
    },
    results: {
      submitElapsedMs: submitElapsed,
      accepted: accepted.length,
      rejected: rejected.length,
      rejectedSample: rejected.slice(0, 5),
      outcomes,
      drained,
      acceptLatencyMs: acceptStats,
      acceptBreakdown,
      endToEndMs: e2eStats,
      endToEndServerSideMs: serverStats,
      statusPolls: polls,
      serverLatencyMs: server?.latencyMs ?? null,
      serverWindow: server?.window ?? null,
      cost: server?.cost ?? null,
      accuracyUnderLoad,
    },
    checks,
  };

  const outDir = path.join(HERE, "results");
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `${args.label}.json`);
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));

  // --- print
  const pad = (s, n) => String(s).padEnd(n);
  const padL = (s, n) => String(s).padStart(n);
  log(`\n  ${pad("CHECK", 38)} ${padL("ACTUAL", 10)} ${padL("BUDGET", 10)}   RESULT`);
  log(`  ${"-".repeat(74)}`);
  for (const c of checks) {
    log(
      `  ${pad(c.name, 38)} ${padL(`${c.actual ?? "n/a"}${c.unit === "%" ? "%" : ""}`, 10)} ` +
        `${padL(`${c.budget}${c.unit === "%" ? "%" : ""}`, 10)}   ${c.pass ? "pass" : "FAIL"}`,
    );
  }
  log(`\n  accept latency   p50 ${acceptStats.p50}ms   p95 ${acceptStats.p95}ms   max ${acceptStats.max}ms`);
  if (acceptBreakdown) {
    const b = acceptBreakdown;
    log(`  └ on the server  handler p95 ${b.handlerMs.p95}ms (database p95 ${b.dbMs.p95}ms) · ${b.coldStarts} cold start(s): warm p95 ${b.warmClientMs.p95}ms, cold p95 ${b.coldClientMs.p95 ?? "n/a"}ms`);
  }
  log(`  end-to-end       p50 ${e2eStats.p50}ms   p95 ${e2eStats.p95}ms   p99 ${e2eStats.p99}ms   max ${e2eStats.max}ms   (as the student sees it)`);
  log(`  └ server-side    p50 ${serverStats.p50}ms   p95 ${serverStats.p95}ms   (accept + queue + grade, before the poll notices)`);
  if (server?.latencyMs) {
    log(`  server queue wait p95 ${server.latencyMs.queueWait.p95}ms · grade p95 ${server.latencyMs.grade.p95}ms`);
  }
  if (server?.cost?.costedGrades) {
    log(`  model spend      $${server.cost.totalUsd.toFixed(4)} over ${server.cost.costedGrades} grades ($${server.cost.perGradeUsd.toFixed(5)}/grade, as the gateway reported)`);
  }
  if (accuracyUnderLoad) {
    log(`  accuracy         ${Math.round(accuracyUnderLoad.inRange * 100)}% of ${accuracyUnderLoad.graded} grades inside their label's range (informational)`);
  }
  log(`  outcomes         graded ${outcomes.graded} · failed ${outcomes.failed} · stuck ${outcomes.stuck}`);
  log(`\n  VERDICT: ${verdict}`);
  log(`  report written to ${path.relative(process.cwd(), outFile)}`);
  if (teacherToken) log(`  teacher view: ${args.url}/teacher/${teacherToken}`);

  // --- clean up
  if (!args.keepFixture) {
    const del = await jsonFetch(
      `${args.url}/api/admin/fixture?label=${encodeURIComponent(args.label)}`,
      { method: "DELETE", headers: { "x-worker-secret": args.secret } },
      60_000,
    );
    log(`  fixture cleaned up (${del.body?.deleted ?? 0} assignment(s) removed)\n`);
  } else {
    log(`  fixture kept for inspection: label=${args.label}\n`);
  }

  process.exit(verdict === "SHIP" ? 0 : 1);
}

if (IS_MAIN) {
  main().catch((err) => {
    console.error("\n  load test crashed:", err);
    process.exit(2);
  });
}

// Exported for load/model.test.mjs -- the arrival model and the statistics are
// the parts that can be wrong in a way that silently invalidates a whole run,
// so they are the parts worth testing directly.
export { buildSchedule, peakRate, quantile, stats, lognormal, parseArgs };

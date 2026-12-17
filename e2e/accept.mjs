// Who may submit work, checked against a running app (npm run dev, or --url).
//
// Accepting a submission is one SQL statement (app/api/submissions/route.ts):
// it checks the problem, the student and their class together. That is fast,
// and easy to get subtly wrong, so every way in -- and every way it must be
// refused -- is checked here. Creates two throwaway classes and removes them.
//
//   node --env-file=.env.local e2e/accept.mjs [--url http://localhost:3000]
import assert from "node:assert/strict";
import pg from "pg";

const i = process.argv.indexOf("--url");
const BASE = (i > 0 ? process.argv[i + 1] : process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const secret = process.env.WORKER_SECRET;
assert.ok(secret, "WORKER_SECRET must be set (it creates the throwaway classes)");

const IMG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAJUlEQVR42mNgYGD4z0AswK" +
  "aAGJ1EmzBqwKgBowaMGjBqwKgBAIzOBQWh3n1CAAAAAElFTkSuQmCC";
const LABEL = `e2e-accept-${Date.now()}`;

async function fixture(students) {
  const r = await fetch(`${BASE}/api/admin/fixture`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-worker-secret": secret },
    body: JSON.stringify({ students, problems: 2, label: LABEL }),
  });
  assert.equal(r.status, 200, "could not create a test class");
  return r.json();
}

async function submit(problemId, headers) {
  const r = await fetch(`${BASE}/api/submissions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ problemId, imageDataUrl: IMG }),
  });
  return { status: r.status, body: await r.json(), timing: r.headers.get("server-timing") };
}

const mine = await fixture(2); // the class under test
const other = await fixture(1); // a different class
const tok = (cls, n) => cls.students[n].token;
const cookie = (cls, token) => `goblins_s_${cls.joinCode}=${token}`;

const cases = [
  ["header token, own class", mine.problemIds[0], { "x-student-token": tok(mine, 0) }, 202],
  ["class cookie, own class", mine.problemIds[1], { cookie: cookie(mine, tok(mine, 1)) }, 202],
  [
    "cookies for two classes, one of them this one",
    mine.problemIds[1],
    { cookie: `${cookie(other, tok(other, 0))}; ${cookie(mine, tok(mine, 0))}` },
    202,
  ],
  ["another class's token", mine.problemIds[0], { "x-student-token": tok(other, 0) }, 401],
  ["only another class's cookie", mine.problemIds[0], { cookie: cookie(other, tok(other, 0)) }, 401],
  ["another class's token under this class's cookie name", mine.problemIds[0], { cookie: cookie(mine, tok(other, 0)) }, 401],
  ["unrelated cookies only", mine.problemIds[0], { cookie: "theme=dark" }, 401],
  ["no token at all", mine.problemIds[0], {}, 401],
  ["made-up token", mine.problemIds[0], { "x-student-token": "not-a-real-token" }, 401],
  ["problem that does not exist", "00000000-0000-4000-8000-000000000000", { "x-student-token": tok(mine, 0) }, 404],
  ["malformed problem id", "abc'; drop table x;--", { "x-student-token": tok(mine, 0) }, 404],
];

let failed = 0;
try {
  for (const [name, problemId, headers, want] of cases) {
    const got = (await submit(problemId, headers)).status;
    const ok = got === want;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"}  ${name}: HTTP ${got}${ok ? "" : ` (expected ${want})`}`);
  }

  // Re-submitting replaces the work in the same row, and the response says
  // where the server's time went.
  const a = await submit(mine.problemIds[0], { "x-student-token": tok(mine, 0) });
  const b = await submit(mine.problemIds[0], { "x-student-token": tok(mine, 0) });
  const same = a.body.submissionId === b.body.submissionId;
  const timed = /db;dur=[\d.]+, app;dur=[\d.]+/.test(b.timing ?? "");
  if (!same) failed++;
  if (!timed) failed++;
  console.log(`${same ? "ok  " : "FAIL"}  re-submitting replaces the same submission`);
  console.log(`${timed ? "ok  " : "FAIL"}  Server-Timing reported: ${b.timing}`);
} finally {
  if (process.env.DATABASE_URL) {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    await c.query(`DELETE FROM assignments WHERE title = $1`, [LABEL]);
    await c.end();
  }
}

console.log(failed ? `\n${failed} FAILED` : `\nall ${cases.length + 2} passed`);
process.exit(failed ? 1 : 0);

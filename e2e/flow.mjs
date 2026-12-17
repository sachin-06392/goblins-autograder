/**
 * End-to-end browser test of the whole product loop, in a real browser:
 *
 *   teacher creates an assignment -> edits and saves a rubric -> student joins,
 *   draws on the whiteboard, submits, sees their score -> reloads mid-grade ->
 *   finishes -> comes back on a "different device" -> teacher reads the report,
 *   opens a piece of work, overrules the grader -> a failed grade is marked by
 *   hand -> bad links fail politely.
 *
 * It fails on any console error or unexpected failed request, not just on a
 * missing element, so it catches the class of bug a happy-path click-through
 * sails past.
 *
 *   npx playwright install chromium     (once)
 *   npm run dev                         (in another terminal, GRADER_MODE=mock)
 *   npm run test:e2e
 *
 * Env: BASE (default http://localhost:3000), DATABASE_URL (to stage the
 * "grader gave up" case), SHOTS (screenshot directory).
 */
import fs from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3000";
const SHOTS = process.env.SHOTS ?? "e2e/screenshots";
const DB = process.env.DATABASE_URL ?? "postgresql://goblins@127.0.0.1:5432/goblins";
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const note = (m) => console.log("  " + m);

function watch(page, who) {
  page.on("console", (m) => { if (m.type() === "error") problems.push(`[${who}] console: ${m.text()}`); });
  page.on("pageerror", (e) => problems.push(`[${who}] pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().includes("favicon")) problems.push(`[${who}] HTTP ${r.status()} ${r.request().method()} ${r.url()}`); });
}

// Draw strokes on the whiteboard with the real pointer pipeline.
async function scribble(page, strokes) {
  const box = await page.locator("canvas.board").boundingBox();
  for (const s of strokes) {
    await page.mouse.move(box.x + s[0][0], box.y + s[0][1]);
    await page.mouse.down();
    for (const [x, y] of s.slice(1)) await page.mouse.move(box.x + x, box.y + y, { steps: 4 });
    await page.mouse.up();
  }
}
// "3 x 12 = 36" / "36 - 19 = 17" as rough handwriting
const WORK = [
  [[40,60],[70,50],[55,80],[75,105],[40,112]],            // 3
  [[100,70],[125,100]], [[125,70],[100,100]],             // x
  [[150,60],[150,110]],                                   // 1
  [[170,65],[195,55],[195,80],[170,110],[200,110]],       // 2
  [[225,78],[255,78]], [[225,92],[255,92]],               // =
  [[280,60],[310,52],[295,80],[312,104],[280,112]],       // 3
  [[350,55],[330,90],[340,110],[358,100],[350,85],[333,90]], // 6
  [[40,190],[70,180],[55,210],[75,235],[40,242]],         // 3
  [[110,185],[90,220],[100,240],[118,230],[110,215],[93,220]], // 6
  [[140,212],[170,212]],                                  // -
  [[195,190],[195,240]],                                  // 1
  [[235,205],[215,198],[218,215],[236,208],[236,240]],    // 9
  [[260,208],[290,208]], [[260,222],[290,222]],           // =
  [[315,190],[315,240]],                                  // 1
  [[335,192],[365,192],[345,240]],                        // 7
  [[300,255],[380,255]],                                  // underline
];

const browser = await chromium.launch();
try {
  // ---------------- teacher
  const tctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2 });
  const t = await tctx.newPage(); watch(t, "teacher");
  await t.goto(BASE + "/");
  await t.waitForSelector("text=Make an assignment");
  await t.screenshot({ path: `${SHOTS}/01-home.png` });
  note("home renders");

  await t.click("text=Make an assignment");
  await t.waitForURL("**/teacher/new");
  await t.click("text=Use an example");
  await t.fill("#t", "Fractions and word problems — Friday check-in");
  await t.screenshot({ path: `${SHOTS}/02-new-assignment.png`, fullPage: true });
  await t.click("text=Create and get a class code");
  await t.waitForURL(/\/teacher\/[^/]+$/, { timeout: 30000 });
  await t.waitForSelector(".code");
  const code = (await t.locator(".code").innerText()).trim();
  const teacherUrl = t.url();
  note(`assignment created, class code ${code}`);
  await t.screenshot({ path: `${SHOTS}/03-teacher-empty.png` });

  await t.click("button:has-text('Rubrics')");
  await t.waitForSelector("text=Save rubric");
  const firstCrit = t.locator("input[id$='-0-c']").first();
  await firstCrit.fill("Sets up the multiplication correctly");
  await t.locator("button:has-text('Save rubric')").first().click();
  await t.waitForSelector("button:has-text('Saved')", { timeout: 10000 });
  await t.waitForTimeout(1900); // let "Saved" settle back
  await t.screenshot({ path: `${SHOTS}/04-rubric-editor.png`, fullPage: true });
  // the edit must survive a reload
  await t.reload(); await t.click("button:has-text('Rubrics')");
  await t.waitForSelector("text=Save rubric");
  const persisted = await t.locator("input[id$='-0-c']").first().inputValue();
  if (persisted !== "Sets up the multiplication correctly") problems.push(`rubric edit did not persist (got "${persisted}")`);
  note("rubric edited, saved, survives reload");

  // ---------------- student (tablet-ish viewport, separate cookie jar)
  const sctx = await browser.newContext({ viewport: { width: 820, height: 1000 }, deviceScaleFactor: 2, hasTouch: false });
  const s = await sctx.newPage(); watch(s, "student");
  await s.goto(BASE + "/");
  await s.fill("#join-code", code.toLowerCase()); // kids type lowercase
  await s.click("button:has-text('Start')");
  await s.waitForURL(`**/s/${code}`);
  await s.fill("#name", "Maya R");
  await s.screenshot({ path: `${SHOTS}/05-student-join.png` });
  await s.click("button:has-text(\"Let's go\")");
  await s.waitForSelector("canvas.board");
  note("student joined");

  // empty submit must be refused client-side
  await s.click("button:has-text('Submit this answer')");
  await s.waitForSelector("text=Show your working on the board");
  note("empty submission refused");

  await scribble(s, WORK);
  if (await s.locator("text=Show your working on the board").count()) problems.push("stale 'show your working' error still visible after drawing");
  // undo removes exactly the last stroke; redraw it
  await s.click("button:has-text('Undo')");
  await scribble(s, [WORK[WORK.length - 1]]);
  await s.screenshot({ path: `${SHOTS}/06-student-whiteboard.png` });
  await s.click("button:has-text('Submit this answer')");
  await s.waitForSelector("text=Marking your work");
  await s.screenshot({ path: `${SHOTS}/07-student-waiting.png` });
  await s.waitForSelector("text=How it was marked", { timeout: 90000 });
  await s.screenshot({ path: `${SHOTS}/08-student-score.png`, fullPage: true });
  note("problem 1 graded and shown");

  await s.click("button:has-text('Next problem')");
  await s.waitForSelector("canvas.board");
  const boardEmpty = await s.locator("button:has-text('Undo')").isDisabled();
  if (!boardEmpty) problems.push("whiteboard was not fresh for problem 2");
  await scribble(s, WORK.slice(0, 9));
  await s.fill("#note", "I made the bottoms the same first.");
  await s.click("button:has-text('Submit this answer')");
  // reload mid-grade: must come back to the waiting/result state, not a blank board
  await s.waitForSelector("text=Marking your work");
  await s.reload();
  await s.waitForSelector("text=/Marking your work|How it was marked|couldn.t mark/", { timeout: 15000 });
  if (await s.locator("canvas.board").count()) problems.push("reload mid-grade dropped the student back onto an empty board");
  await s.waitForSelector("text=/How it was marked|couldn.t mark/", { timeout: 90000 });
  note("reload mid-grade resumes correctly");
  await s.click("button:has-text('Finish')");
  await s.waitForSelector("text=All done");
  await s.screenshot({ path: `${SHOTS}/09-student-done.png` });
  note("student finished");

  // ---------------- second student, only does problem 1
  const s2ctx = await browser.newContext({ viewport: { width: 820, height: 1000 } });
  const s2 = await s2ctx.newPage(); watch(s2, "student2");
  await s2.goto(`${BASE}/s/${code}`);
  await s2.fill("#name", "Jordan T");
  await s2.click("button:has-text(\"Let's go\")");
  await s2.waitForSelector("canvas.board");
  await scribble(s2, WORK.slice(0, 5));
  await s2.click("button:has-text('Submit this answer')");
  await s2.waitForSelector("text=/How it was marked|couldn.t mark/", { timeout: 90000 });

  // ---------------- "different device": fresh context, same name
  const dctx = await browser.newContext({ viewport: { width: 820, height: 1000 } });
  const d = await dctx.newPage(); watch(d, "device2");
  await d.goto(`${BASE}/s/${code}`);
  await d.fill("#name", "maya r"); // different case, same child
  await d.click("button:has-text(\"Let's go\")");
  await d.waitForSelector("text=All done", { timeout: 15000 });
  note("same student on a fresh device resumes with data intact");

  // ---------------- teacher report (fresh context = teacher's other device)
  const t2ctx = await browser.newContext({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 2 });
  const t2 = await t2ctx.newPage(); watch(t2, "teacher-device2");
  await t2.goto(teacherUrl);
  await t2.waitForSelector("text=Where the class struggled");
  await t2.waitForSelector("td:has-text('Maya R')");
  await t2.waitForSelector("td:has-text('Jordan T')");
  const rowCount = await t2.locator("table").first().locator("tbody tr").count();
  if (rowCount !== 2) problems.push(`expected 2 students in the report, found ${rowCount} (duplicate from a case-different name?)`);
  await t2.click("text=Got it");
  await t2.screenshot({ path: `${SHOTS}/10-teacher-report.png`, fullPage: true });
  note("teacher report shows both students from a fresh device");

  // ---------------- teacher opens a piece of work and overrules the grader
  const mayaRow = t2.locator("tbody tr", { hasText: "Maya R" }).first();
  await mayaRow.locator("button.pill-btn").first().click();
  await t2.waitForSelector("img.work-img");
  const img = await t2.locator("img.work-img").evaluate((el) => ({ w: el.naturalWidth, h: el.naturalHeight }));
  if (!(img.w > 100 && img.h > 100)) problems.push(`student's whiteboard image did not load for the teacher (${img.w}x${img.h})`);
  await t2.waitForTimeout(500);
  await t2.screenshot({ path: `${SHOTS}/11-teacher-review.png`, fullPage: true });
  await t2.fill("#override", "9");
  await t2.fill("#reason", "Full method marks when every step is shown, even if it is messy.");
  await t2.click("button:has-text('Save score')");
  await t2.waitForSelector("button:has-text('Saved')");
  await mayaRow.locator("button.pill-btn", { hasText: "9/10 ✓" }).first().waitFor({ timeout: 10000 });
  note("teacher sees the student's actual whiteboard and can override the score");

  // ---------------- the override teaches the grader, and the class can be re-marked with it
  await t2.waitForSelector("text=will be marked your way");
  await t2.waitForSelector("text=learning from 1 correction");
  await t2.waitForSelector("text=Full method marks when every step is shown");
  await t2.click("button:has-text('my way')");
  await t2.waitForSelector("text=/answers? re-marked/", { timeout: 60000 });
  await t2.screenshot({ path: `${SHOTS}/11b-teacher-teaching.png`, fullPage: true });
  note("a correction with a reason teaches the grader; re-marking the class completes");

  // ---------------- grades export
  const [dl] = await Promise.all([t2.waitForEvent("download"), t2.click("a:has-text('Grades (CSV)')")]);
  if (!/\.csv$/.test(dl.suggestedFilename())) problems.push(`gradebook download named ${dl.suggestedFilename()}`);
  const csv = await t2.request.get(teacherUrl.replace("/teacher/", "/api/assignments/") + "/export?format=gradebook");
  const csvText = await csv.text();
  if (!/text\/csv/.test(csv.headers()["content-type"] ?? "")) problems.push("gradebook export is not text/csv");
  if (!csvText.includes("Maya R") || !csvText.includes("Jordan T") || !csvText.includes("Q1 (out of 10)")) {
    problems.push("gradebook export is missing students or questions");
  }
  if (!/^\uFEFF?Student,/.test(csvText)) problems.push("gradebook export does not start with its header");
  const detailed = await (await t2.request.get(teacherUrl.replace("/teacher/", "/api/assignments/") + "/export?format=detailed")).text();
  if (!detailed.includes("Full method marks when every step is shown")) problems.push("detailed export lacks the teacher's reason");
  note("grades download as CSV (gradebook and every answer)");
  // an out-of-range override is refused by the server, not silently clamped
  await t2.fill("#override", "99");
  await t2.click("button:has-text('Save score')");
  await t2.waitForSelector("text=score must be between 0 and 10");
  await t2.click("button:has-text('Close')");

  // ---------------- a submission the grader gave up on -> "needs review" -> teacher marks it
  // Staged directly in the database: making a real grade fail three times on
  // demand would mean reconfiguring the server mid-test.
  {
    // node-postgres rather than the psql binary, so this runs on machines without Postgres installed
    const { default: pg } = await import("pg");
    const db = new pg.Client({ connectionString: DB });
    await db.connect();
    await db.query(
      `UPDATE submissions SET status='failed', score=NULL, feedback=NULL, attempts=3, error='gateway 503: upstream unavailable'
        WHERE student_id IN (SELECT id FROM students WHERE display_name='Jordan T' AND assignment_id IN (SELECT id FROM assignments WHERE join_code=$1))`,
      [code],
    );
    await db.end();
  }
  await t2.reload();
  const jordanRow = t2.locator("tbody tr", { hasText: "Jordan T" }).first();
  await jordanRow.locator("button.pill-btn", { hasText: "needs review" }).click();
  await t2.waitForSelector("text=couldn’t mark this one");
  await t2.waitForSelector("img.work-img");
  await t2.fill("#override", "6.5");
  await t2.click("button:has-text('Save score')");
  await jordanRow.locator("button.pill-btn", { hasText: "6.5/10" }).first().waitFor({ timeout: 10000 });
  await t2.screenshot({ path: `${SHOTS}/12-teacher-after-review.png`, fullPage: true });
  note("'needs review' is actionable: teacher marked the failed submission by hand");
  // the expected 400 from the deliberate out-of-range override is not a problem
  for (let i = problems.length - 1; i >= 0; i--) if (/HTTP 400 PATCH .*\/submissions\//.test(problems[i])) problems.splice(i, 1);
  for (let i = problems.length - 1; i >= 0; i--) if (/console: Failed to load resource.*400/.test(problems[i])) problems.splice(i, 1);

  // bad code / bad teacher link are handled, not crashed
  const e = await (await browser.newContext()).newPage();
  await e.goto(`${BASE}/s/ZZZZZZ`);
  await e.waitForSelector("text=couldn't find that class code");
  await e.goto(`${BASE}/teacher/not-a-real-token`);
  await e.waitForSelector("text=couldn't find that assignment link");
  note("bad class code and bad teacher link show friendly errors");
} catch (err) {
  problems.push("E2E aborted: " + (err?.message ?? err).split("\n")[0]);
} finally {
  await browser.close();
}

// expected 404s from the deliberate bad-link checks are not problems
const real = problems.filter((p) => !/HTTP 404 GET .*(ZZZZZZ|not-a-real-token)/.test(p));
console.log(real.length ? `\nPROBLEMS (${real.length}):\n- ` + real.join("\n- ") : "\nE2E PASSED — no console errors, no failed requests");
process.exit(real.length ? 1 : 0);

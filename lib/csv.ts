/**
 * Grade exports. Pure functions over the class report, so they are tested
 * without a database (lib/csv.test.ts) and the route stays a thin wrapper.
 */
import type { RubricCriterion } from "./grader";

/**
 * One CSV cell. Quoted when it has to be, and defused when it could run: a
 * student can type any display name, and Excel or Sheets executes a cell that
 * starts with =, +, - or @ as a formula (OWASP "CSV injection"). Those get a
 * leading apostrophe, which spreadsheets show as plain text. Numbers are
 * written as numbers, so negative scores (impossible here anyway) stay numeric.
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows to a file Excel opens correctly: BOM for UTF-8 names, CRLF line ends. */
export function toCsv(rows: unknown[][]): string {
  return "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export type ExportProblem = {
  id: string;
  position: number;
  prompt: string;
  rubric: RubricCriterion[];
  max_points: string | number;
};
export type ExportStudent = { id: string; display_name: string; created_at: string | Date };
export type ExportSubmission = {
  student_id: string;
  problem_id: string;
  status: string;
  score: string | number | null;
  max_score: string | number | null;
  grader_mode: string | null;
  created_at: string | Date;
  finished_at: string | Date | null;
  feedback: {
    summary?: string;
    criteria?: Array<{ id: string; awarded: number; note?: string }>;
    transcription?: string | null;
    teacherOverride?: { reason?: string | null } | null;
  } | null;
};

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const round = (x: number) => Math.round(x * 100) / 100;
const iso = (v: string | Date | null | undefined) => (v ? new Date(v).toISOString().replace("T", " ").slice(0, 16) : "");

function statusText(s: ExportSubmission | undefined) {
  if (!s) return "not submitted";
  if (s.status === "failed") return "needs review";
  if (s.status === "queued" || s.status === "grading") return "still marking";
  return null;
}

/**
 * The gradebook: one row per student, one column per question, ready to paste
 * into a school's gradebook. A question that has no mark yet is an empty cell
 * (not a zero -- an unmarked answer is not a wrong one), and the Notes column
 * says why. Percent is of the whole assignment, as a gradebook counts it.
 */
export function gradebookCsv(problems: ExportProblem[], students: ExportStudent[], subs: ExportSubmission[]): string {
  const outOf = problems.reduce((a, p) => a + Number(p.max_points), 0);
  const header = [
    "Student",
    ...problems.map((p) => `Q${p.position} (out of ${Number(p.max_points)})`),
    "Total",
    "Out of",
    "Percent",
    "Questions marked",
    "Notes",
  ];
  const by = new Map(subs.map((s) => [`${s.student_id}:${s.problem_id}`, s]));
  const rows: unknown[][] = [header];
  for (const st of students) {
    let total = 0;
    let marked = 0;
    const notes: string[] = [];
    const cells = problems.map((p) => {
      const s = by.get(`${st.id}:${p.id}`);
      const why = statusText(s);
      if (why) {
        notes.push(`Q${p.position} ${why}`);
        return null;
      }
      const sc = num(s!.score) ?? 0;
      total += sc;
      marked++;
      if (s!.grader_mode === "teacher") notes.push(`Q${p.position} marked by teacher`);
      return sc;
    });
    rows.push([
      st.display_name,
      ...cells,
      round(total),
      outOf,
      outOf > 0 ? round((total / outOf) * 100) : null,
      `${marked}/${problems.length}`,
      notes.join("; "),
    ]);
  }
  return toCsv(rows);
}

/** Every answer on its own row, with the per-criterion marks, the feedback and what the grader read. */
export function detailedCsv(problems: ExportProblem[], students: ExportStudent[], subs: ExportSubmission[]): string {
  const header = [
    "Student",
    "Question",
    "Problem",
    "Status",
    "Score",
    "Out of",
    "Marked by",
    "Criteria",
    "Feedback",
    "Teacher's reason",
    "What the grader read",
    "Submitted",
    "Marked",
  ];
  const by = new Map(subs.map((s) => [`${s.student_id}:${s.problem_id}`, s]));
  const rows: unknown[][] = [header];
  for (const st of students) {
    for (const p of problems) {
      const s = by.get(`${st.id}:${p.id}`);
      if (!s) {
        rows.push([st.display_name, `Q${p.position}`, p.prompt, "not submitted", null, Number(p.max_points), "", "", "", "", "", "", ""]);
        continue;
      }
      const graded = s.status === "graded";
      const crit = graded
        ? (p.rubric ?? [])
            .map((c) => `${c.criterion}: ${s.feedback?.criteria?.find((x) => x.id === c.id)?.awarded ?? 0}/${c.points}`)
            .join("; ")
        : "";
      rows.push([
        st.display_name,
        `Q${p.position}`,
        p.prompt,
        statusText(s) ?? "marked",
        graded ? num(s.score) : null,
        num(s.max_score) ?? Number(p.max_points),
        !graded ? "" : s.grader_mode === "teacher" ? "Teacher" : s.grader_mode === "real" ? "Auto-grader" : "Simulated grader",
        crit,
        graded ? s.feedback?.summary ?? "" : "",
        s.feedback?.teacherOverride?.reason ?? "",
        s.grader_mode === "real" || s.grader_mode === "teacher" ? (s.feedback?.transcription ?? "").replace(/\n/g, " | ") : "",
        iso(s.created_at),
        graded ? iso(s.finished_at) : "",
      ]);
    }
  }
  return toCsv(rows);
}

/** A filename from the assignment title: safe on every OS, still recognisable. */
export function exportFilename(title: string, kind: "gradebook" | "detailed", now = new Date()): string {
  const slug =
    title
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .toLowerCase()
      .slice(0, 50) || "assignment";
  return `${slug}-${kind === "gradebook" ? "grades" : "answers"}-${now.toISOString().slice(0, 10)}.csv`;
}

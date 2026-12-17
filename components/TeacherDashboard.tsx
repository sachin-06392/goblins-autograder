"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Goblin } from "./Goblin";

type Criterion = { id: string; criterion: string; points: number; full?: string; partial?: string; none?: string };
type Problem = { id: string; position: number; prompt: string; answer_key: string | null; rubric: Criterion[]; max_points: string | number };
type Submission = {
  id: string; student_id: string; problem_id: string; position: number;
  status: "queued" | "grading" | "graded" | "failed";
  score: string | null; max_score: string | null;
  feedback: Feedback | null;
  attempts: number; error: string | null; grader_mode: string | null;
  queued_at?: string | null;
  finished_at?: string | null;
};

type Feedback = {
  summary?: string;
  criteria?: Array<{ id: string; awarded: number; note: string }>;
  transcription?: string | null;
  answerCheck?: string | null;
  teacherOverride?: {
    modelScore: number | null;
    previousScore: number | null;
    reason: string | null;
    teach: boolean;
    at: string;
  };
  remark?: { previousScore: number | string; at: string };
  learning?: {
    used: number;
    applied: { id: string | null; studentName: string | null; position: number | null } | null;
    check: string | null;
  } | null;
};

const fmtScore = (n: number | string | null | undefined) =>
  n === null || n === undefined ? "—" : String(Math.round(Number(n) * 100) / 100);

const AVATAR_COLORS = ["#6c47ff", "#f0603f", "#12a46f", "#e08a00", "#0ea5e9", "#d946ef", "#14968c", "#e5484d"];
function avatarColor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}
type Student = { id: string; display_name: string };
type Payload = {
  assignment: { id: string; title: string; subject: string; gradeLevel: string; joinCode: string };
  problems: Problem[];
  report: { students: Student[]; submissions: Submission[] };
  queue: { queued: number; grading: number };
  mode?: string;
};

const POLL_IDLE_MS = 10_000;
const POLL_BUSY_MS = 2_500;

export function TeacherDashboard({ token }: { token: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"report" | "rubrics">("report");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Returns the payload as well as storing it, so the poll loop can decide its
  // next interval from fresh data instead of a stale closure.
  const load = useCallback(async (): Promise<Payload | null> => {
    try {
      const res = await fetch(`/api/assignments/${token}`, { cache: "no-store" });
      if (res.status === 404) throw new Error("We couldn't find that assignment link.");
      if (!res.ok) throw new Error("Couldn't load this assignment.");
      const json = (await res.json()) as Payload;
      setData(json);
      setErr(null);
      return json;
    } catch (e: any) {
      setErr(e?.message ?? "Couldn't load this assignment.");
      return null;
    }
  }, [token]);

  // Poll faster while anything is still grading, slower when the class is idle.
  // A teacher watching a test in progress wants it to feel live; a teacher
  // reading results the next morning should not generate traffic for nothing.
  useEffect(() => {
    let cancelled = false;
    async function tick() {
      const fresh = await load();
      if (cancelled) return;
      const pending = (fresh?.queue.queued ?? 0) + (fresh?.queue.grading ?? 0);
      timer.current = setTimeout(tick, pending > 0 ? POLL_BUSY_MS : POLL_IDLE_MS);
    }
    tick();
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);

  if (err) return <div className="banner err">{err}</div>;
  if (!data) return <p className="muted"><span className="spinner" /> Loading…</p>;

  const subs = data.report.submissions;
  const graded = subs.filter((x) => x.status === "graded");
  const needsReview = subs.filter((x) => x.status === "failed").length;
  const avg = graded.length
    ? graded.reduce((acc, x) => acc + pct(Number(x.score ?? 0), Number(x.max_score ?? 0)), 0) / graded.length
    : null;

  return (
    <>
      <div className="dash-head">
        <div className="card" style={{ margin: 0, display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <span className="eyebrow">📋 Class report</span>
          <h1 style={{ margin: "8px 0 4px" }}>{data.assignment.title}</h1>
          <p className="muted" style={{ margin: 0 }}>
            {data.problems.length} problem{data.problems.length === 1 ? "" : "s"} ·{" "}
            {data.report.students.length} student{data.report.students.length === 1 ? "" : "s"} joined
          </p>
        </div>
        <ShareCard code={data.assignment.joinCode} />
      </div>

      <div className="stats">
        <Stat icon="🧑‍🎓" tint="var(--primary-soft)" value={String(data.report.students.length)} label="students joined" />
        <Stat icon="✅" tint="var(--good-soft)" value={String(graded.length)} label="answers marked" />
        <Stat
          icon="📈"
          tint="var(--sun-soft)"
          value={avg === null ? "—" : `${Math.round(avg * 100)}%`}
          label="class average"
        />
        <Stat
          icon={needsReview > 0 ? "👀" : "🎉"}
          tint={needsReview > 0 ? "var(--bad-soft)" : "var(--surface-2)"}
          value={String(needsReview)}
          label="need your review"
        />
      </div>

      <BookmarkNote />

      <div className="spread" style={{ marginBottom: 14 }}>
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === "report"} onClick={() => setTab("report")}>
            Class report
          </button>
          <button role="tab" aria-selected={tab === "rubrics"} onClick={() => setTab("rubrics")}>
            Rubrics
          </button>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <a
            className="btn ghost"
            href={`/api/assignments/${token}/export?format=gradebook`}
            download
            title="One row per student, one column per question — opens in Excel, Google Sheets or your gradebook"
          >
            ⬇ Grades (CSV)
          </a>
          <a
            className="btn ghost"
            href={`/api/assignments/${token}/export?format=detailed`}
            download
            title="Every answer on its own row, with criteria, feedback and what the grader read"
          >
            ⬇ Every answer
          </a>
        </div>
        {(data.queue.queued > 0 || data.queue.grading > 0) && (
          <span className="pill mid">
            <span className="spinner" style={{ width: 11, height: 11, borderWidth: 2, marginRight: 2 }} />
            marking {data.queue.queued + data.queue.grading} now
          </span>
        )}
      </div>

      {tab === "report" ? (
        <Report data={data} token={token} onChanged={load} />
      ) : (
        <Rubrics token={token} problems={data.problems} onSaved={load} />
      )}
    </>
  );
}

function Stat({ icon, tint, value, label }: { icon: string; tint: string; value: string; label: string }) {
  return (
    <div className="card stat">
      <div className="ico" style={{ background: tint }} aria-hidden>
        {icon}
      </div>
      <div>
        <b>{value}</b>
        <span>{label}</span>
      </div>
    </div>
  );
}

function ShareCard({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="card share">
      <label style={{ marginBottom: 8 }}>Students join with</label>
      <div className="code">{code}</div>
      <div style={{ marginTop: 12 }}>
        <button
          className={copied ? "" : "ghost"}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(`${window.location.origin}/s/${code}`);
              setCopied(true);
              setTimeout(() => setCopied(false), 1800);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? "✓ Link copied" : "🔗 Copy student link"}
        </button>
      </div>
    </div>
  );
}

function BookmarkNote() {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <div className="banner info" style={{ justifyContent: "space-between", alignItems: "center" }}>
      <span>
        <span aria-hidden>🔖 </span>
        <strong>Bookmark this page.</strong> There&rsquo;s no login — this private link is how you get
        back to your class report from any device.
      </span>
      <button className="ghost" style={{ padding: "6px 14px", fontSize: 13 }} onClick={() => setHidden(true)}>
        Got it
      </button>
    </div>
  );
}

function pct(score: number, max: number) {
  return max > 0 ? score / max : 0;
}

function ScoreCell({ sub, onOpen }: { sub: Submission | undefined; onOpen: (id: string) => void }) {
  if (!sub) return <span className="pill idle">—</span>;
  if (sub.status === "queued" || sub.status === "grading") {
    return (
      <span className="pill mid" title="Submitted, waiting on the grader">
        <span className="spinner" style={{ width: 10, height: 10, borderWidth: 2, marginRight: 5 }} />
        grading
      </span>
    );
  }
  // Every finished cell is a button: the score is a claim, and the teacher
  // should always be one tap from the work it is a claim about.
  if (sub.status === "failed") {
    return (
      <button className="pill bad pill-btn" onClick={() => onOpen(sub.id)} title="Couldn't be marked automatically — open to mark it yourself">
        needs review
      </button>
    );
  }
  const score = Number(sub.score ?? 0);
  const max = Number(sub.max_score ?? 0);
  const p = pct(score, max);
  const cls = p >= 0.8 ? "good" : p >= 0.5 ? "mid" : "bad";
  return (
    <button className={`pill ${cls} pill-btn`} onClick={() => onOpen(sub.id)} title="Open this student's work">
      {score}/{max}
      {sub.grader_mode === "teacher" && <span aria-label="marked by you"> ✓</span>}
      {sub.feedback?.learning?.applied && <span title="Marked the way you mark (followed one of your corrections)"> 🍎</span>}
      <RemarkDelta sub={sub} />
    </button>
  );
}

/** "was 8.5" marker on a score a re-mark changed. */
function RemarkDelta({ sub }: { sub: Submission }) {
  const r = sub.feedback?.remark;
  if (!r || sub.status !== "graded") return null;
  const before = Number(r.previousScore);
  const now = Number(sub.score ?? 0);
  if (before === now) return null;
  return (
    <span className={`delta ${now < before ? "down" : "up"}`} title={`Re-marked with your corrections: was ${fmtScore(before)}`}>
      {now < before ? "▼" : "▲"}
      <span className="visually-hidden"> was {fmtScore(before)}</span>
    </span>
  );
}

/**
 * Where the teacher sees what the grader has learned from them, switches a
 * correction off, and re-marks what was marked before they corrected it.
 */
function TeachingPanel({ data, token, onChanged }: { data: Payload; token: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const names = new Map(data.report.students.map((s) => [s.id, s.display_name]));
  const subs = data.report.submissions;

  const corrections = subs
    .filter((s) => s.grader_mode === "teacher" && s.feedback?.teacherOverride && s.feedback.teacherOverride.modelScore !== null)
    .sort((a, b) => (b.feedback!.teacherOverride!.at ?? "").localeCompare(a.feedback!.teacherOverride!.at ?? ""));
  const teaching = corrections.filter((s) => s.feedback!.teacherOverride!.teach);
  // Same rule as the server (lib/learning.ts, remarkAssignment): only grades
  // made before the latest correction have something new to learn.
  const latest = teaching.reduce((m, s) => (s.feedback!.teacherOverride!.at > m ? s.feedback!.teacherOverride!.at : m), "");
  const eligible = latest
    ? subs.filter(
        (s) => s.status === "graded" && s.grader_mode !== "teacher" && s.finished_at && new Date(s.finished_at) < new Date(latest),
      ).length
    : 0;
  const pending = subs.filter((s) => s.queued_at && (s.status === "queued" || s.status === "grading")).length;
  const remarked = subs.filter((s) => s.feedback?.remark && s.status === "graded");
  const changed = remarked.filter((s) => Number(s.feedback!.remark!.previousScore) !== Number(s.score));
  const followed = subs.filter((s) => s.feedback?.learning?.applied).length;

  async function remark() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/assignments/${token}/remark`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Couldn't start the re-mark.");
      setStarted(json.requeued);
      onChanged();
    } catch (e: any) {
      setMsg(e?.message ?? "Couldn't start the re-mark.");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(id: string, teach: boolean) {
    await fetch(`/api/assignments/${token}/submissions/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ teach }),
    }).catch(() => {});
    onChanged();
  }

  return (
    <div className="card teach">
      <div className="spread" style={{ marginBottom: 6 }}>
        <h2 style={{ margin: 0 }}>🧠 Teaching the grader</h2>
        <span className={`pill ${teaching.length ? "brand" : "idle"}`}>
          {teaching.length ? `learning from ${teaching.length} correction${teaching.length === 1 ? "" : "s"}` : "nothing to learn yet"}
        </span>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        When you change a score, the grader remembers what it gave, what you gave, and your reason. Every answer it
        marks in this class after that is checked against your corrections, and marked your way when it&rsquo;s the
        same kind of answer.
        {followed > 0 && (
          <>
            {" "}
            So far <strong>{followed}</strong> answer{followed === 1 ? " was" : "s were"} marked your way 🍎.
          </>
        )}
      </p>
      {data.mode && data.mode !== "real" && (
        <div className="banner warn" style={{ marginBottom: 12 }}>
          <span aria-hidden>🧪</span>
          <span>
            This deployment uses the simulated grader, which can&rsquo;t learn. Corrections are saved and are used once
            real grading is on.
          </span>
        </div>
      )}

      {corrections.length > 0 && (
        <div className="corrections">
          {corrections.map((s) => {
            const o = s.feedback!.teacherOverride!;
            const name = names.get(s.student_id) ?? "Student";
            return (
              <div className={`correction ${o.teach ? "" : "off"}`} key={s.id}>
                <span className="who">
                  <span className="avatar" style={{ background: avatarColor(name) }} aria-hidden>
                    {initials(name)}
                  </span>
                  {name} · Q{s.position}
                </span>
                <span className="change">
                  <s>{fmtScore(o.modelScore)}</s> → <b>{fmtScore(s.score)}</b>
                </span>
                <span className="why">{o.reason ? `“${o.reason}”` : <span className="muted">no reason given</span>}</span>
                <button className="ghost small" onClick={() => toggle(s.id, !o.teach)}>
                  {o.teach ? "Stop using" : "Use again"}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="row" style={{ marginTop: 14, alignItems: "center" }}>
        <button onClick={remark} disabled={busy || pending > 0 || eligible === 0}>
          {busy ? "Starting…" : eligible > 0 ? `Re-mark ${eligible} answer${eligible === 1 ? "" : "s"} my way` : "Nothing new to re-mark"}
        </button>
        {pending > 0 ? (
          <span className="pill mid">
            <span className="spinner" style={{ width: 11, height: 11, borderWidth: 2 }} /> re-marking… {pending} left
          </span>
        ) : remarked.length > 0 ? (
          <span className="muted" aria-live="polite">
            {started !== null ? "Done — " : "Last re-mark: "}
            {remarked.length} answer{remarked.length === 1 ? "" : "s"} re-marked, <strong>{changed.length} changed</strong>
            {changed.length > 0 && " (▲▼ in the table)"}.
          </span>
        ) : (
          <span className="muted">
            {teaching.length === 0
              ? "Change a score and say why — then you can re-mark the class your way."
              : eligible > 0
                ? "Answers marked before your latest correction keep their old score until you re-mark."
                : "Every answer was marked with all of your corrections in front of the grader."}
          </span>
        )}
      </div>
      {msg && <div className="banner err" style={{ marginTop: 10 }}>{msg}</div>}
    </div>
  );
}

function Report({
  data,
  token,
  onChanged,
}: {
  data: Payload;
  token: string;
  onChanged: () => void;
}) {
  const { students, submissions } = data.report;
  const [openId, setOpenId] = useState<string | null>(null);
  const byStudent = useMemo(() => {
    const m = new Map<string, Map<string, Submission>>();
    for (const s of submissions) {
      if (!m.has(s.student_id)) m.set(s.student_id, new Map());
      m.get(s.student_id)!.set(s.problem_id, s);
    }
    return m;
  }, [submissions]);

  const totalPoints = data.problems.reduce((sum, p) => sum + Number(p.max_points), 0);

  const rows = students.map((st) => {
    const subs = byStudent.get(st.id) ?? new Map<string, Submission>();
    const graded = data.problems.filter((p) => subs.get(p.id)?.status === "graded");
    const earned = graded.reduce((s, p) => s + Number(subs.get(p.id)!.score ?? 0), 0);
    const possible = graded.reduce((s, p) => s + Number(subs.get(p.id)!.max_score ?? 0), 0);
    return { st, subs, done: graded.length, earned, possible };
  });

  // Per-problem averages tell a teacher which question to reteach, which is the
  // thing they actually act on. Only graded submissions count.
  const perProblem = data.problems.map((p) => {
    const got = submissions.filter((s) => s.problem_id === p.id && s.status === "graded");
    const avg = got.length
      ? got.reduce((s, x) => s + pct(Number(x.score ?? 0), Number(x.max_score ?? 0)), 0) / got.length
      : null;
    return { p, n: got.length, avg };
  });

  if (students.length === 0) {
    return (
      <div className="card marking">
        <Goblin mood="wave" size={120} bob />
        <h2 style={{ marginTop: 6 }}>Nobody has joined yet</h2>
        <p className="muted" style={{ margin: 0 }}>
          Give out the class code above. Scores land here live as students submit.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="card flush">
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Student</th>
                {data.problems.map((p) => (
                  <th key={p.id} className="num" title={p.prompt}>
                    Q{p.position}
                  </th>
                ))}
                <th className="num">Total</th>
                <th style={{ width: 110 }}>Progress</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ st, subs, done, earned, possible }) => (
                <tr key={st.id}>
                  <td>
                    <span className="who">
                      <span className="avatar" style={{ background: avatarColor(st.display_name) }} aria-hidden>
                        {initials(st.display_name)}
                      </span>
                      {st.display_name}
                    </span>
                  </td>
                  {data.problems.map((p) => (
                    <td key={p.id} className="num">
                      <ScoreCell sub={subs.get(p.id)} onOpen={setOpenId} />
                    </td>
                  ))}
                  <td className="num" style={{ fontWeight: 850 }}>
                    {possible > 0 ? `${earned}/${possible}` : "—"}
                  </td>
                  <td>
                    <div className="progress" title={`${done} of ${data.problems.length} graded`}>
                      <span style={{ width: `${(done / Math.max(1, data.problems.length)) * 100}%` }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {openId && (
        <SubmissionDetail
          key={openId}
          token={token}
          id={openId}
          onClose={() => setOpenId(null)}
          onChanged={onChanged}
        />
      )}

      <TeachingPanel data={data} token={token} onChanged={onChanged} />

      <div className="card">
        <div className="spread" style={{ marginBottom: 14 }}>
          <h2 style={{ margin: 0 }}>Where the class struggled</h2>
          <span className="muted">class average per question</span>
        </div>
        <div className="bars">
          {perProblem.map(({ p, n, avg }) => {
            const tone = avg === null ? "idle" : avg >= 0.8 ? "good" : avg >= 0.5 ? "mid" : "bad";
            return (
              <div className="bar-row" key={p.id} title={p.prompt}>
                <span className="q">Q{p.position}</span>
                <div style={{ minWidth: 0 }}>
                  <div className="prompt">{p.prompt}</div>
                  <div className="track">
                    <span
                      style={{
                        width: `${Math.round((avg ?? 0) * 100)}%`,
                        background: tone === "idle" ? "var(--surface-3)" : `var(--${tone})`,
                      }}
                    />
                  </div>
                </div>
                <span style={{ textAlign: "right" }}>
                  {avg === null ? (
                    <span className="muted">—</span>
                  ) : (
                    <span className={`pill ${tone}`}>{Math.round(avg * 100)}%</span>
                  )}
                  <div className="muted" style={{ fontSize: 12 }}>
                    {n} marked
                  </div>
                </span>
              </div>
            );
          })}
        </div>
        <p className="muted" style={{ marginBottom: 0, marginTop: 16 }}>
          {totalPoints} points available in total. Tap any score to see the student&rsquo;s work and
          change the mark.
        </p>
      </div>
    </>
  );
}

type Detail = {
  id: string; status: string; score: string | null; max_score: string | null;
  feedback: Feedback | null;
  error: string | null; image_data_url: string | null; work_text: string | null;
  grader_mode: string | null; student_name: string; position: number; prompt: string;
  rubric: Criterion[]; max_points: string | number;
};

/** One student's work on one problem: what they drew, how it was marked, and a
 *  way for the teacher to overrule the mark. */
function SubmissionDetail({
  token,
  id,
  onClose,
  onChanged,
}: {
  token: string;
  id: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [score, setScore] = useState("");
  const [reason, setReason] = useState("");
  const [teach, setTeach] = useState(true);
  const [learned, setLearned] = useState<boolean | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const ref = useRef<HTMLDivElement | null>(null);

  const fetchDetail = useCallback(async () => {
    try {
      const res = await fetch(`/api/assignments/${token}/submissions/${id}`, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const json = (await res.json()) as Detail;
      setD(json);
      setScore(json.score === null ? "" : String(Number(json.score)));
      setReason(json.feedback?.teacherOverride?.reason ?? "");
    } catch {
      setErr("Couldn't load this piece of work.");
    }
  }, [token, id]);

  useEffect(() => {
    fetchDetail();
  }, [fetchDetail]);

  useEffect(() => {
    if (d) ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [d?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!d) return;
    setErr(null);
    setState("saving");
    try {
      const res = await fetch(`/api/assignments/${token}/submissions/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ score: Number(score), reason, teach }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Couldn't save.");
      setLearned(Boolean(json.teach));
      setState("saved");
      await fetchDetail();
      onChanged();
      setTimeout(() => setState("idle"), 1600);
    } catch (e: any) {
      setErr(e?.message ?? "Couldn't save.");
      setState("idle");
    }
  }

  if (err && !d) return <div className="banner err">{err}</div>;
  if (!d) return <div className="card"><span className="spinner" /> Loading work…</div>;

  const max = Number(d.max_points);
  const byId = new Map((d.feedback?.criteria ?? []).map((c) => [c.id, c]));
  const failed = d.status === "failed";

  return (
    <div className="card pop" ref={ref} style={{ borderColor: "var(--primary)", boxShadow: "0 0 0 4px var(--primary-soft), var(--shadow-lg)" }}>
      <div className="spread" style={{ marginBottom: 10 }}>
        <h2 style={{ margin: 0 }} className="who">
          <span className="avatar" style={{ background: avatarColor(d.student_name) }} aria-hidden>
            {initials(d.student_name)}
          </span>
          {d.student_name} · Q{d.position}
        </h2>
        <button className="ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <p style={{ marginTop: 0, color: "var(--ink-2)" }}>{d.prompt}</p>

      {failed && (
        <div className="banner err">
          The grader couldn&rsquo;t mark this one after a few tries. The work is below — give it a
          score and it will show in the report like any other.
        </div>
      )}

      <div className="detail-grid">
        <div>
          <label>Their working</label>
          {d.image_data_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="work-img" src={d.image_data_url} alt={`Whiteboard work by ${d.student_name}`} />
          ) : (
            <p className="muted">No drawing — they typed a note only.</p>
          )}
          {d.work_text && (
            <p style={{ marginBottom: 0 }}>
              <span className="muted">Their note: </span>
              {d.work_text}
            </p>
          )}
          {d.feedback?.transcription && d.grader_mode === "real" && (
            <>
              <label style={{ marginTop: 14 }}>What the grader read</label>
              <div className="read-box">{d.feedback.transcription}</div>
              {d.feedback.answerCheck && (
                <>
                  <label style={{ marginTop: 12 }}>What the grader checked</label>
                  <p className="check-box">{d.feedback.answerCheck}</p>
                </>
              )}
              <p className="muted" style={{ marginTop: 6, marginBottom: 0 }}>
                If this doesn&rsquo;t match their working, the mark may be off — change it below.
              </p>
            </>
          )}
        </div>

        <div>
          <label>How it was marked{d.grader_mode === "teacher" ? " (by you)" : ""}</label>
          {d.grader_mode === "teacher" && d.feedback?.teacherOverride?.modelScore != null && (
            <p className="learn-note">
              ✏️ You changed this from <s>{fmtScore(d.feedback.teacherOverride.modelScore)}</s> to{" "}
              <b>{fmtScore(d.score)}</b>.{" "}
              {d.feedback.teacherOverride.teach
                ? "The grader is learning from this."
                : "The grader is not using this correction."}
            </p>
          )}
          {d.grader_mode !== "teacher" && d.feedback?.learning?.applied && (
            <p className="learn-note">
              🍎 Marked your way: followed your correction on{" "}
              <b>
                {d.feedback.learning.applied.studentName ?? "another answer"}
                {d.feedback.learning.applied.position ? `’s Q${d.feedback.learning.applied.position}` : ""}
              </b>
              .
              {d.feedback.learning.check && <span className="muted"> {d.feedback.learning.check}</span>}
            </p>
          )}
          {d.grader_mode !== "teacher" && d.feedback?.learning && !d.feedback.learning.applied && (
            <p className="muted" style={{ marginTop: 0, fontSize: 14 }}>
              Checked against your {d.feedback.learning.used} correction{d.feedback.learning.used === 1 ? "" : "s"} — none
              was about this kind of answer, so it was marked as usual.
            </p>
          )}
          {d.grader_mode !== "teacher" && d.feedback?.remark && Number(d.feedback.remark.previousScore) !== Number(d.score) && (
            <p className="muted" style={{ marginTop: 0, fontSize: 14 }}>
              Re-marked with your corrections — it was {fmtScore(d.feedback.remark.previousScore)} before.
            </p>
          )}
          {d.feedback?.summary && <p style={{ marginTop: 0 }}>{d.feedback.summary}</p>}
          {!failed &&
            d.rubric.map((c) => {
              const got = byId.get(c.id);
              if (!got) return null;
              return (
                <div className="crit" key={c.id}>
                  <div>
                    <strong>{c.criterion}</strong>
                    {got.note && <div className="note">{got.note}</div>}
                  </div>
                  <span className="pill idle" style={{ whiteSpace: "nowrap", height: "fit-content" }}>
                    {got.awarded} / {c.points}
                  </span>
                </div>
              );
            })}

          <div style={{ borderTop: "1px solid var(--line)", marginTop: 14, paddingTop: 14, background: "var(--surface-2)", margin: "14px -6px 0", padding: "14px", borderRadius: "var(--radius-sm)" }}>
            <label htmlFor="override">{failed ? "Give it a score" : "Disagree? Change the score"}</label>
            <div className="row">
              <input
                id="override"
                type="number"
                min={0}
                max={max}
                step={0.5}
                value={score}
                onChange={(e) => setScore(e.target.value)}
                style={{ width: 110 }}
              />
              <span className="muted">out of {max}</span>
              <button onClick={save} disabled={state === "saving" || score === ""}>
                {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "Save score"}
              </button>
            </div>
            {!failed && (
              <>
                <label htmlFor="reason" style={{ marginTop: 12 }}>
                  Why? <span className="muted">(optional — the grader learns from this)</span>
                </label>
                <textarea
                  id="reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Copying the answer down wrong still loses the answer marks in my class."
                  style={{ minHeight: 56 }}
                  maxLength={500}
                />
                <label className="check" htmlFor="teach">
                  <input id="teach" type="checkbox" checked={teach} onChange={(e) => setTeach(e.target.checked)} />
                  Teach the grader to mark answers like this one my way
                </label>
              </>
            )}
            {state === "saved" && learned && (
              <p className="learn-note" role="status" style={{ marginBottom: 0 }}>
                🧠 Got it. New answers in this class that are like this one will be marked your way. To re-mark the ones
                already marked, use <b>Teaching the grader</b> below.
              </p>
            )}
            {err && <p style={{ color: "var(--bad)", fontSize: 14, marginBottom: 0 }}>{err}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

function Rubrics({
  token,
  problems,
  onSaved,
}: {
  token: string;
  problems: Problem[];
  onSaved: () => void;
}) {
  return (
    <>
      <p className="sub">
        These are drafts. Change the wording or the points and the grader follows your version — it
        only ever awards points the rubric allows.
      </p>
      {problems.map((p) => (
        <RubricEditor key={p.id} token={token} problem={p} onSaved={onSaved} />
      ))}
    </>
  );
}

function RubricEditor({
  token,
  problem,
  onSaved,
}: {
  token: string;
  problem: Problem;
  onSaved: () => void;
}) {
  const [rubric, setRubric] = useState<Criterion[]>(problem.rubric ?? []);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  // If a poll brings in a newer rubric while we are not mid-edit, take it.
  useEffect(() => {
    if (state === "idle") setRubric(problem.rubric ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [problem.rubric]);

  const total = rubric.reduce((s, c) => s + (Number(c.points) || 0), 0);

  function patch(i: number, p: Partial<Criterion>) {
    setRubric((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));
    setState("idle");
  }

  async function save() {
    setState("saving");
    try {
      const res = await fetch(`/api/assignments/${token}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ problemId: problem.id, rubric }),
      });
      if (!res.ok) throw new Error();
      const json = await res.json();
      setRubric(json.rubric);
      setState("saved");
      onSaved();
      setTimeout(() => setState("idle"), 1600);
    } catch {
      setState("error");
    }
  }

  return (
    <div className="card stack">
      <div className="spread">
        <h3 style={{ margin: 0 }}>Q{problem.position}</h3>
        <span className="pill idle">{total} points</span>
      </div>
      <p style={{ margin: 0, color: "var(--ink-2)" }}>{problem.prompt}</p>

      {rubric.map((c, i) => (
        <div key={c.id ?? i} style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          <div className="row" style={{ alignItems: "flex-end" }}>
            <div style={{ flex: "1 1 260px" }}>
              <label htmlFor={`${problem.id}-${i}-c`}>Criterion</label>
              <input
                id={`${problem.id}-${i}-c`}
                type="text"
                value={c.criterion}
                onChange={(e) => patch(i, { criterion: e.target.value })}
              />
            </div>
            <div style={{ width: 96 }}>
              <label htmlFor={`${problem.id}-${i}-p`}>Points</label>
              <input
                id={`${problem.id}-${i}-p`}
                type="number"
                min={0}
                max={50}
                value={c.points}
                onChange={(e) => patch(i, { points: Number(e.target.value) })}
              />
            </div>
            <button
              type="button"
              className="danger"
              onClick={() => {
                setRubric((rs) => rs.filter((_, j) => j !== i));
                setState("idle");
              }}
            >
              Remove
            </button>
          </div>
          <div style={{ marginTop: 8 }}>
            <label htmlFor={`${problem.id}-${i}-f`}>What earns full credit</label>
            <input
              id={`${problem.id}-${i}-f`}
              type="text"
              value={c.full ?? ""}
              onChange={(e) => patch(i, { full: e.target.value })}
            />
          </div>
        </div>
      ))}

      <div className="row">
        <button
          type="button"
          className="ghost"
          onClick={() => {
            setRubric((rs) => [
              ...rs,
              { id: `c${rs.length + 1}`, criterion: "", points: 1, full: "" },
            ]);
            setState("idle");
          }}
        >
          Add criterion
        </button>
        <button type="button" onClick={save} disabled={state === "saving"}>
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "Save rubric"}
        </button>
        {state === "error" && <span className="pill bad">Didn&rsquo;t save — try again</span>}
      </div>
    </div>
  );
}

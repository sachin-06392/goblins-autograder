"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Goblin } from "./Goblin";

type Criterion = { id: string; criterion: string; points: number; full?: string; partial?: string; none?: string };
type Problem = { id: string; position: number; prompt: string; answer_key: string | null; rubric: Criterion[]; max_points: string | number };
type Submission = {
  id: string; student_id: string; problem_id: string; position: number;
  status: "queued" | "grading" | "graded" | "failed";
  score: string | null; max_score: string | null;
  feedback: { summary?: string; criteria?: Array<{ id: string; awarded: number; note: string }> } | null;
  attempts: number; error: string | null; grader_mode: string | null;
};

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
    </button>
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
  feedback: {
    summary?: string;
    criteria?: Array<{ id: string; awarded: number; note: string }>;
    transcription?: string | null;
  } | null;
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
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const ref = useRef<HTMLDivElement | null>(null);

  const fetchDetail = useCallback(async () => {
    try {
      const res = await fetch(`/api/assignments/${token}/submissions/${id}`, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const json = (await res.json()) as Detail;
      setD(json);
      setScore(json.score === null ? "" : String(Number(json.score)));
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
        body: JSON.stringify({ score: Number(score) }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Couldn't save.");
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
              <p className="muted" style={{ marginTop: 6, marginBottom: 0 }}>
                If this doesn&rsquo;t match their working, the mark may be off — change it below.
              </p>
            </>
          )}
        </div>

        <div>
          <label>How it was marked{d.grader_mode === "teacher" ? " (by you)" : ""}</label>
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

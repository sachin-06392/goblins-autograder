"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Goblin } from "./Goblin";
import { Whiteboard, WhiteboardHandle } from "./Whiteboard";

type Problem = {
  id: string;
  position: number;
  prompt: string;
  maxPoints: number;
  criteria: Array<{ id: string; criterion: string; points: number }>;
};
type Submission = {
  id: string;
  problem_id: string;
  status: "queued" | "grading" | "graded" | "failed";
  score: string | null;
  max_score: string | null;
  feedback: {
    summary?: string;
    criteria?: Array<{ id: string; awarded: number; note: string }>;
    byTeacher?: boolean;
    remarked?: boolean;
    followedTeacher?: boolean;
  } | null;
  error: string | null;
};
type Payload = {
  assignment: { title: string; joinCode: string };
  problems: Problem[];
  student: { id: string; name: string } | null;
  submissions: Submission[];
};

export function StudentFlow({ code }: { code: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/student?code=${encodeURIComponent(code)}`, { cache: "no-store" });
    if (res.status === 404) {
      setErr("We couldn't find that class code. Check it with your teacher.");
      return;
    }
    if (!res.ok) {
      setErr("Something went wrong loading this assignment.");
      return;
    }
    setData(await res.json());
    setErr(null);
  }, [code]);

  useEffect(() => {
    load();
  }, [load]);

  if (err)
    return (
      <div className="card marking">
        <Goblin mood="encourage" size={130} />
        <h2 style={{ marginTop: 10 }}>Hmm, that didn&rsquo;t work</h2>
        <div className="banner err" style={{ display: "inline-flex", margin: 0 }}>{err}</div>
        <p style={{ marginTop: 18 }}>
          <a href="/">Try another code</a>
        </p>
      </div>
    );
  if (!data) return <p className="muted"><span className="spinner" /> Loading…</p>;
  if (!data.student) return <NameGate code={code} title={data.assignment.title} onJoined={load} />;

  return <Work code={code} data={data} reload={load} />;
}

function NameGate({
  code,
  title,
  onJoined,
}: {
  code: string;
  title: string;
  onJoined: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function join(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setErr("Type your name so your teacher knows whose work this is.");
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/join", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, name }),
      });
      if (!res.ok) throw new Error((await res.json())?.error ?? "Couldn't join.");
      onJoined();
    } catch (e: any) {
      setErr(e?.message ?? "Couldn't join.");
      setBusy(false);
    }
  }

  return (
    <div className="card rise" style={{ maxWidth: 560, margin: "10px auto", padding: 30, textAlign: "center" }}>
      <Goblin mood="wave" size={120} bob />
      <span className="pill brand" style={{ marginTop: 8 }}>Class {code}</span>
      <h1 style={{ margin: "12px 0 4px" }}>{title}</h1>
      <p className="muted" style={{ marginTop: 0 }}>Hi! What should I call you?</p>
      <form onSubmit={join} className="stack" style={{ marginTop: 14, textAlign: "left" }}>
        <div>
          <label htmlFor="name">Your name</label>
          <input
            id="name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="First name and last initial is fine"
            autoComplete="off"
          />
        </div>
        {err && <p style={{ color: "var(--bad)", margin: 0, fontSize: 14 }}>{err}</p>}
        <button type="submit" className="big block" disabled={busy}>
          {busy ? "Joining…" : "Let's go"}
        </button>
        <p className="muted" style={{ margin: 0 }}>
          Coming back on a different device? Type the same name and you&rsquo;ll pick up where you
          left off.
        </p>
      </form>
    </div>
  );
}

function Work({ code, data, reload }: { code: string; data: Payload; reload: () => void }) {
  const byProblem = new Map(data.submissions.map((s) => [s.problem_id, s]));
  // Resume at the first problem without a finished submission.
  const firstUnfinished = data.problems.findIndex((p) => {
    const s = byProblem.get(p.id);
    return !s || (s.status !== "graded" && s.status !== "failed");
  });
  const [idx, setIdx] = useState(firstUnfinished === -1 ? data.problems.length : firstUnfinished);

  if (idx >= data.problems.length) {
    return <Done data={data} onReview={() => setIdx(0)} />;
  }

  const problem = data.problems[idx];
  return (
    <>
      <div className="spread" style={{ marginBottom: 14 }}>
        <div>
          <div className="muted" style={{ fontWeight: 750 }}>
            {data.assignment.title}
          </div>
          <div style={{ fontWeight: 850, fontSize: 18 }}>Hi {data.student?.name.split(" ")[0]} 👋</div>
        </div>
        <Stepper
          total={data.problems.length}
          current={idx}
          done={data.problems.map((p) => {
            const s = byProblem.get(p.id);
            return s?.status === "graded" || s?.status === "failed";
          })}
          onJump={(i) => setIdx(i)}
        />
      </div>
      <ProblemView
        key={problem.id}
        code={code}
        problem={problem}
        index={idx}
        total={data.problems.length}
        existing={byProblem.get(problem.id)}
        onNext={() => {
          setIdx((i) => i + 1);
          reload();
        }}
      />
    </>
  );
}

function ProblemView({
  code,
  problem,
  index,
  total,
  existing,
  onNext,
}: {
  code: string;
  problem: Problem;
  index: number;
  total: number;
  existing?: Submission;
  onNext: () => void;
}) {
  const board = useRef<WhiteboardHandle | null>(null);
  // A student who reloads mid-grade should land back on "marking your work",
  // not on an empty board that invites them to submit again.
  const [phase, setPhase] = useState<"work" | "waiting" | "result">(() => {
    if (existing?.status === "graded" || existing?.status === "failed") return "result";
    if (existing?.status === "queued" || existing?.status === "grading") return "waiting";
    return "work";
  });
  const [sub, setSub] = useState<Submission | null>(existing ?? null);
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [waited, setWaited] = useState(0);

  // Poll until the grader finishes. Brisk (1s rising to 2s) for the first 20
  // seconds, when a score is probably about to land and every poll interval is
  // dead time added to the student's wait; then a gentle 4s, because by then the
  // queue is clearly backed up and thirty tabs hammering it would not help.
  useEffect(() => {
    if (phase !== "waiting" || !sub?.id) return;
    let stop = false;
    let delay = 1000;
    const started = Date.now();

    async function tick() {
      if (stop) return;
      try {
        const res = await fetch(`/api/submissions?id=${sub!.id}`, { cache: "no-store" });
        const json = await res.json();
        setWaited(Math.round((Date.now() - started) / 1000));
        if (json.status === "graded" || json.status === "failed") {
          setSub(json);
          setPhase("result");
          return;
        }
      } catch {
        /* keep polling; a dropped poll is not a failure */
      }
      delay = Date.now() - started < 20_000 ? Math.min(2000, Math.round(delay * 1.35)) : 4000;
      if (!stop) setTimeout(tick, delay);
    }
    const t = setTimeout(tick, delay);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [phase, sub?.id]);

  async function submit() {
    const image = board.current?.toDataUrl() ?? null;
    if (!image && !note.trim()) {
      setErr("Show your working on the board (or type a note) before you submit.");
      return;
    }
    setErr(null);
    setPhase("waiting");
    try {
      const res = await fetch("/api/submissions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ problemId: problem.id, imageDataUrl: image, workText: note || null }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Couldn't send your work.");
      setSub({
        id: json.submissionId,
        problem_id: problem.id,
        status: "queued",
        score: null,
        max_score: null,
        feedback: null,
        error: null,
      });
    } catch (e: any) {
      setErr(e?.message ?? "Couldn't send your work.");
      setPhase("work");
    }
  }

  return (
    <>
      <div className="card problem-card rise" aria-label={`Problem ${index + 1} of ${total}, class ${code}`}>
        <div className="spread">
          <span className="pill brand">
            Problem {index + 1} of {total}
          </span>
          <span className="pill sun">⭐ {problem.maxPoints} points</span>
        </div>
        <p className="q">{problem.prompt}</p>
      </div>

      {phase === "work" && (
        <>
          {/* Any touch on the board or the note clears a stale "show your
              working" error -- it should not sit there accusing a student who
              has already started fixing it. */}
          <div className="card rise rise-2" onPointerDown={() => setErr(null)} onInput={() => setErr(null)}>
            <Whiteboard ref={board} />
            <div style={{ marginTop: 16 }}>
              <label htmlFor="note">Want to explain anything? (optional)</label>
              <textarea
                id="note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="You don't have to write anything here."
                style={{ minHeight: 52 }}
              />
            </div>
          </div>
          {err && (
            <div className="banner err pop" role="alert">
              <span aria-hidden>✋</span>
              <span>{err}</span>
            </div>
          )}
          <div className="action-bar">
            <button className="ghost" onClick={() => board.current?.clear()}>
              Clear the board
            </button>
            <button className="big" onClick={submit}>
              Submit this answer →
            </button>
          </div>
          <p className="muted" style={{ marginTop: 14, textAlign: "right" }}>
            You&rsquo;ll see your score once you submit — you can&rsquo;t change it after that.
          </p>
        </>
      )}

      {phase === "waiting" && (
        <div className="card marking pop" aria-live="polite">
          <Goblin mood="think" size={150} />
          <h2 style={{ marginTop: 8, fontSize: 24 }}>
            Marking your work<span className="dots"><span>.</span><span>.</span><span>.</span></span>
          </h2>
          <p className="muted" style={{ margin: 0 }}>
            {waited < 12
              ? MARKING_LINES[Math.min(MARKING_LINES.length - 1, Math.floor(waited / 3))]
              : "Still going — a lot of the class submitted at once. Hang tight, your work is saved."}
          </p>
          <div className="shimmer" />
        </div>
      )}

      {phase === "result" && sub && (
        <Result sub={sub} problem={problem} isLast={index + 1 === total} onNext={onNext} />
      )}
    </>
  );
}

const MARKING_LINES = [
  "Reading every step you wrote…",
  "Checking your method…",
  "Checking the sums…",
  "Almost there…",
];

/** Counts up from 0 to `to` over `ms`, for the score reveal. */
function useCountUp(to: number, ms = 900) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return setV(to);
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      const eased = 1 - Math.pow(1 - k, 3);
      setV(Math.round(to * eased * 2) / 2);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return v;
}

function tone(p: number) {
  if (p >= 0.9) return { mood: "cheer" as const, title: "Brilliant!", stars: 3, color: "var(--good)" };
  if (p >= 0.7) return { mood: "happy" as const, title: "Great work!", stars: 2, color: "var(--good)" };
  if (p >= 0.4) return { mood: "happy" as const, title: "Good effort!", stars: 1, color: "var(--mid)" };
  return { mood: "encourage" as const, title: "Let\u2019s learn from this one", stars: 0, color: "var(--bad)" };
}

function ScoreRing({ score, max, color, size = 156 }: { score: number; max: number; color: string; size?: number }) {
  const shown = useCountUp(score);
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setDrawn(max > 0 ? score / max : 0), 60);
    return () => clearTimeout(t);
  }, [score, max]);
  const r = 64;
  const c = 2 * Math.PI * r;
  return (
    <div className="ring" style={{ width: size, height: size }} aria-label={`${score} out of ${max}`}>
      <svg viewBox="0 0 160 160" aria-hidden>
        <circle className="track" cx="80" cy="80" r={r} fill="none" strokeWidth="14" />
        <circle
          className="value"
          cx="80"
          cy="80"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="14"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - drawn)}
        />
      </svg>
      <div className="label" aria-hidden>
        <div>
          <b>{shown}</b>
          <small>out of {max}</small>
        </div>
      </div>
    </div>
  );
}

const CONFETTI = ["#6c47ff", "#ffb020", "#12a46f", "#ff6b8a", "#22d3ee", "#f0603f"];

function Confetti({ pieces = 70 }: { pieces?: number }) {
  // Random once per mount; purely decorative.
  const bits = useMemo(
    () =>
      Array.from({ length: pieces }, (_, i) => ({
        left: Math.random() * 100,
        delay: Math.random() * 0.5,
        d: 1.4 + Math.random() * 1.4,
        dx: (Math.random() - 0.5) * 220,
        r: (Math.random() - 0.5) * 1080,
        color: CONFETTI[i % CONFETTI.length],
        round: Math.random() < 0.3,
      })),
    [pieces],
  );
  return (
    <div className="confetti" aria-hidden>
      {bits.map((b, i) => (
        <i
          key={i}
          style={
            {
              left: `${b.left}%`,
              background: b.color,
              borderRadius: b.round ? "50%" : 2,
              "--delay": `${b.delay}s`,
              "--d": `${b.d}s`,
              "--dx": `${b.dx}px`,
              "--r": `${b.r}deg`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}

function Stepper({
  total,
  current,
  done,
  onJump,
}: {
  total: number;
  current: number;
  done: boolean[];
  onJump: (i: number) => void;
}) {
  return (
    <nav className="stepper" aria-label="Problems">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} style={{ display: "contents" }}>
          {i > 0 && <span className={`bar ${done[i - 1] ? "done" : ""}`} aria-hidden />}
          <span
            className={`dot ${i === current ? "now" : done[i] ? "done" : ""}`}
            aria-current={i === current ? "step" : undefined}
            title={done[i] ? `Problem ${i + 1} — done` : `Problem ${i + 1}`}
            onClick={() => done[i] && onJump(i)}
            style={{ cursor: done[i] ? "pointer" : "default" }}
          >
            {done[i] && i !== current ? "✓" : i + 1}
          </span>
        </span>
      ))}
    </nav>
  );
}

function Result({
  sub,
  problem,
  isLast,
  onNext,
}: {
  sub: Submission;
  problem: Problem;
  isLast: boolean;
  onNext: () => void;
}) {
  if (sub.status === "failed") {
    return (
      <>
        <div className="card marking pop">
          <Goblin mood="encourage" size={130} />
          <h2 style={{ marginTop: 8 }}>We couldn&rsquo;t mark this one</h2>
          <p className="muted" style={{ margin: 0 }}>
            Your work is saved and your teacher will look at it themselves. Nothing you did was
            wrong.
          </p>
        </div>
        <div className="action-bar" style={{ justifyContent: "flex-end" }}>
          <button className="big" onClick={onNext}>
            {isLast ? "Finish" : "Next problem"}
          </button>
        </div>
      </>
    );
  }

  const score = Number(sub.score ?? 0);
  const max = Number(sub.max_score ?? problem.maxPoints);
  const p = max > 0 ? score / max : 0;
  const t = tone(p);
  const byId = new Map((sub.feedback?.criteria ?? []).map((c) => [c.id, c]));

  return (
    <>
      <div className="card result-hero pop">
        {p >= 0.8 && <Confetti />}
        <ScoreRing score={score} max={max} color={t.color} />
        <div>
          <div className="stars" aria-label={`${t.stars} of 3 stars`}>
            {[0, 1, 2].map((i) => (
              <span key={i} className={i < t.stars ? "on" : "off"}>⭐</span>
            ))}
          </div>
          <p className="mood">{t.title}</p>
          {sub.feedback?.byTeacher ? (
            <span className="pill brand" style={{ marginBottom: 8 }}>✏️ Checked by your teacher</span>
          ) : sub.feedback?.followedTeacher ? (
            <span className="pill brand" style={{ marginBottom: 8 }}>🍎 Marked the way your teacher marks</span>
          ) : null}
          {sub.feedback?.summary && (
            <p style={{ margin: 0, color: "var(--ink-2)", maxWidth: "52ch" }}>{sub.feedback.summary}</p>
          )}
        </div>
      </div>

      <div className="card rise rise-2">
        <h2>How it was marked</h2>
        {problem.criteria.map((c) => {
          const got = byId.get(c.id);
          const awarded = got?.awarded ?? 0;
          const share = c.points > 0 ? awarded / c.points : 0;
          const cls = share >= 1 ? "good" : awarded > 0 ? "mid" : "bad";
          return (
            <div className="crit" key={c.id}>
              <strong>{c.criterion}</strong>
              <span className={`pill ${cls}`} style={{ height: "fit-content" }}>
                {awarded} / {c.points}
              </span>
              <Meter share={share} cls={cls} />
              {got?.note && <div className="note">{got.note}</div>}
            </div>
          );
        })}
      </div>

      <div className="action-bar" style={{ justifyContent: "flex-end" }}>
        <button className="big" onClick={onNext}>
          {isLast ? "Finish" : "Next problem"} →
        </button>
      </div>
    </>
  );
}

function Meter({ share, cls }: { share: number; cls: string }) {
  const [w, setW] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setW(share), 120);
    return () => clearTimeout(t);
  }, [share]);
  return (
    <div className="meter" aria-hidden>
      <span style={{ width: `${Math.round(w * 100)}%`, background: `var(--${cls})` }} />
    </div>
  );
}

function Done({ data, onReview }: { data: Payload; onReview: () => void }) {
  const graded = data.submissions.filter((s) => s.status === "graded");
  const earned = graded.reduce((s, x) => s + Number(x.score ?? 0), 0);
  const possible = graded.reduce((s, x) => s + Number(x.max_score ?? 0), 0);
  const p = possible > 0 ? earned / possible : 0;
  const t = tone(p);
  const byProblem = new Map(data.submissions.map((s) => [s.problem_id, s]));

  return (
    <div className="card done-hero pop">
      {p >= 0.7 && <Confetti pieces={90} />}
      <Goblin mood={p >= 0.7 ? "cheer" : "happy"} size={140} bob />
      <h1 style={{ margin: "8px 0 4px" }}>All done, {data.student?.name.split(" ")[0]}! 🎉</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        {graded.length} of {data.problems.length} problems marked. Your teacher can see this now.
      </p>
      <div style={{ display: "grid", placeItems: "center", marginTop: 10 }}>
        <ScoreRing score={earned} max={possible} color={t.color} size={170} />
      </div>

      <div className="recap">
        {data.problems.map((pr, i) => {
          const s = byProblem.get(pr.id);
          const sc = Number(s?.score ?? 0);
          const mx = Number(s?.max_score ?? pr.maxPoints);
          const share = mx > 0 ? sc / mx : 0;
          return (
            <div className="recap-row" key={pr.id}>
              <span style={{ fontWeight: 750, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {i + 1}. {pr.prompt}
              </span>
              {s?.status === "graded" ? (
                <span className={`pill ${share >= 0.8 ? "good" : share >= 0.5 ? "mid" : "bad"}`}>
                  {sc} / {mx}
                </span>
              ) : (
                <span className="pill idle">{s?.status === "failed" ? "teacher will mark" : "—"}</span>
              )}
            </div>
          );
        })}
      </div>

      <div className="row" style={{ justifyContent: "center", marginTop: 20 }}>
        <button className="ghost" onClick={onReview}>
          Look back at my answers
        </button>
      </div>
    </div>
  );
}

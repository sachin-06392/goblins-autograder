"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  feedback: { summary?: string; criteria?: Array<{ id: string; awarded: number; note: string }> } | null;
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

  if (err) return <div className="banner err">{err}</div>;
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
    <div className="card">
      <h1 style={{ marginBottom: 4 }}>{title}</h1>
      <p className="muted" style={{ marginTop: 0 }}>Class code {code}</p>
      <form onSubmit={join} className="stack" style={{ marginTop: 14 }}>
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
        <button type="submit" className="big" disabled={busy}>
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
      <div className="spread" style={{ marginBottom: 12 }}>
        <span className="muted">
          Problem {index + 1} of {total} · class {code}
        </span>
        <span className="pill idle">{problem.maxPoints} points</span>
      </div>
      <div className="progress" style={{ marginBottom: 18 }}>
        <span style={{ width: `${(index / total) * 100}%` }} />
      </div>

      <div className="card">
        <h1 style={{ fontSize: 21, marginBottom: 10 }}>{problem.prompt}</h1>
      </div>

      {phase === "work" && (
        <>
          {/* Any touch on the board or the note clears a stale "show your
              working" error -- it should not sit there accusing a student who
              has already started fixing it. */}
          <div className="card" onPointerDown={() => setErr(null)} onInput={() => setErr(null)}>
            <label>Show your working</label>
            <Whiteboard ref={board} />
            <div style={{ marginTop: 14 }}>
              <label htmlFor="note">Anything you want to explain? (optional)</label>
              <textarea
                id="note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="You don't have to write anything here."
                style={{ minHeight: 56 }}
              />
            </div>
          </div>
          {err && <div className="banner err">{err}</div>}
          <div className="row">
            <button className="big" onClick={submit}>
              Submit this answer
            </button>
            <button className="ghost" onClick={() => board.current?.clear()}>
              Clear the board
            </button>
          </div>
          <p className="muted" style={{ marginTop: 12 }}>
            You&rsquo;ll see your score once you submit — you can&rsquo;t change it after that.
          </p>
        </>
      )}

      {phase === "waiting" && (
        <div className="card score-hero">
          <span className="spinner" style={{ width: 28, height: 28, borderWidth: 3 }} />
          <h2 style={{ marginTop: 14 }}>Marking your work…</h2>
          <p className="muted" style={{ margin: 0 }}>
            {waited < 12
              ? "This usually takes a few seconds."
              : "Still going — a lot of the class submitted at once. Hang tight, your work is saved."}
          </p>
        </div>
      )}

      {phase === "result" && sub && (
        <Result sub={sub} problem={problem} isLast={index + 1 === total} onNext={onNext} />
      )}
    </>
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
        <div className="card score-hero">
          <h2>We couldn&rsquo;t mark this one</h2>
          <p className="muted" style={{ margin: 0 }}>
            Your work is saved and your teacher will look at it themselves. Nothing you did was
            wrong.
          </p>
        </div>
        <button className="big" onClick={onNext}>
          {isLast ? "Finish" : "Next problem"}
        </button>
      </>
    );
  }

  const score = Number(sub.score ?? 0);
  const max = Number(sub.max_score ?? problem.maxPoints);
  const byId = new Map((sub.feedback?.criteria ?? []).map((c) => [c.id, c]));

  return (
    <>
      <div className="card score-hero">
        <div className="big-score">
          {score}
          <span className="of"> / {max}</span>
        </div>
        {sub.feedback?.summary && (
          <p style={{ maxWidth: "48ch", margin: "12px auto 0", color: "var(--ink-2)" }}>
            {sub.feedback.summary}
          </p>
        )}
      </div>

      <div className="card">
        <h2>How it was marked</h2>
        {problem.criteria.map((c) => {
          const got = byId.get(c.id);
          const awarded = got?.awarded ?? 0;
          const full = awarded >= c.points;
          return (
            <div className="crit" key={c.id}>
              <div>
                <strong>{c.criterion}</strong>
                {got?.note && <div className="note">{got.note}</div>}
              </div>
              <span className={`pill ${full ? "good" : awarded > 0 ? "mid" : "bad"}`} style={{ whiteSpace: "nowrap", height: "fit-content" }}>
                {awarded} / {c.points}
              </span>
            </div>
          );
        })}
      </div>

      <button className="big" onClick={onNext}>
        {isLast ? "Finish" : "Next problem"}
      </button>
    </>
  );
}

function Done({ data, onReview }: { data: Payload; onReview: () => void }) {
  const graded = data.submissions.filter((s) => s.status === "graded");
  const earned = graded.reduce((s, x) => s + Number(x.score ?? 0), 0);
  const possible = graded.reduce((s, x) => s + Number(x.max_score ?? 0), 0);

  return (
    <div className="card score-hero">
      <h1 style={{ marginBottom: 6 }}>All done, {data.student?.name.split(" ")[0]}.</h1>
      <div className="big-score" style={{ marginTop: 10 }}>
        {earned}
        <span className="of"> / {possible}</span>
      </div>
      <p className="muted" style={{ marginTop: 10 }}>
        {graded.length} of {data.problems.length} problems marked. Your teacher can see this now.
      </p>
      <div className="row" style={{ justifyContent: "center", marginTop: 16 }}>
        <button className="ghost" onClick={onReview}>
          Look back at my answers
        </button>
      </div>
    </div>
  );
}

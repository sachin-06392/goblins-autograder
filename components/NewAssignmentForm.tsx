"use client";

import { useState } from "react";

type Row = { prompt: string; answerKey: string };

const EXAMPLE: Row[] = [
  {
    prompt:
      "A baker has 3 trays with 12 buns on each. She sells 19 buns. How many are left? Show your working.",
    answerKey: "3 x 12 = 36; 36 - 19 = 17 buns",
  },
  {
    prompt: "Work out 3/4 + 2/3. Give your answer as a mixed number and show each step.",
    answerKey: "9/12 + 8/12 = 17/12 = 1 5/12",
  },
];

export function NewAssignmentForm() {
  const [title, setTitle] = useState("");
  const [subject, setSubject] = useState("math");
  const [gradeLevel, setGradeLevel] = useState("6");
  const [rows, setRows] = useState<Row[]>([{ prompt: "", answerKey: "" }]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function setRow(i: number, patch: Partial<Row>) {
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    const problems = rows.filter((r) => r.prompt.trim());
    if (!title.trim()) return setErr("Give the assignment a title.");
    if (problems.length === 0) return setErr("Add at least one problem.");

    setBusy(true);
    try {
      const res = await fetch("/api/assignments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, subject, gradeLevel, problems }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Something went wrong.");
      window.location.href = json.teacherUrl;
    } catch (e: any) {
      setErr(e?.message ?? "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="card stack">
        <div>
          <label htmlFor="t">Title</label>
          <input
            id="t"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Fractions — Friday check-in"
          />
        </div>
        <div className="row">
          <div style={{ flex: "1 1 200px" }}>
            <label htmlFor="subj">Subject</label>
            <select id="subj" value={subject} onChange={(e) => setSubject(e.target.value)}>
              <option value="math">Math</option>
              <option value="science">Science</option>
              <option value="english">English</option>
            </select>
          </div>
          <div style={{ flex: "1 1 160px" }}>
            <label htmlFor="gl">Grade level</label>
            <select id="gl" value={gradeLevel} onChange={(e) => setGradeLevel(e.target.value)}>
              {["3", "4", "5", "6", "7", "8", "9", "10"].map((g) => (
                <option key={g} value={g}>
                  Grade {g}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {rows.map((r, i) => (
        <div className="card stack" key={i}>
          <div className="spread">
            <h3 style={{ margin: 0, display: "flex", alignItems: "center", gap: 10 }}>
              <span className="step" style={{ padding: 0, border: "none", background: "none" }}>
                <span className="n">{i + 1}</span>
              </span>
              Problem {i + 1}
            </h3>
            {rows.length > 1 && (
              <button
                type="button"
                className="danger"
                onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
              >
                Remove
              </button>
            )}
          </div>
          <div>
            <label htmlFor={`p${i}`}>What are you asking them to do?</label>
            <textarea
              id={`p${i}`}
              value={r.prompt}
              onChange={(e) => setRow(i, { prompt: e.target.value })}
              placeholder="Include &ldquo;show your working&rdquo; if you want to see the method."
            />
          </div>
          <div>
            <label htmlFor={`a${i}`}>Answer (optional — students never see this)</label>
            <input
              id={`a${i}`}
              type="text"
              value={r.answerKey}
              onChange={(e) => setRow(i, { answerKey: e.target.value })}
              placeholder="Giving the answer makes grading noticeably more accurate."
            />
          </div>
        </div>
      ))}

      <div className="row" style={{ marginBottom: 20 }}>
        <button type="button" className="ghost" onClick={() => setRows((rs) => [...rs, { prompt: "", answerKey: "" }])}>
          ＋ Add another problem
        </button>
        {rows.length === 1 && !rows[0].prompt && (
          <button type="button" className="ghost" onClick={() => setRows(EXAMPLE)}>
            Use an example
          </button>
        )}
      </div>

      {err && <div className="banner err">{err}</div>}

      <button type="submit" className="big block" disabled={busy}>
        {busy ? (
          <>
            <span className="spinner" /> Drafting rubrics…
          </>
        ) : (
          "Create and get a class code"
        )}
      </button>
      {busy && <p className="muted" style={{ marginTop: 10 }}>This takes a few seconds — one draft per problem.</p>}
    </form>
  );
}

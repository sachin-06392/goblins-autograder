"use client";

import { useState } from "react";

export function JoinForm() {
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);

  function go(e: React.FormEvent) {
    e.preventDefault();
    const c = code.trim().toUpperCase();
    if (c.length < 4) {
      setErr("That code looks too short.");
      return;
    }
    window.location.href = `/s/${encodeURIComponent(c)}`;
  }

  return (
    <form onSubmit={go} className="stack" style={{ marginTop: 8 }}>
      <div>
        <label htmlFor="join-code">Class code</label>
        <input
          id="join-code"
          type="text"
          value={code}
          onChange={(e) => {
            setCode(e.target.value.toUpperCase());
            setErr(null);
          }}
          placeholder="e.g. H4KQRT"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          maxLength={10}
          style={{ fontFamily: "var(--mono)", letterSpacing: "0.14em", fontSize: 19 }}
        />
      </div>
      {err && <p className="muted" style={{ color: "var(--bad)", margin: 0 }}>{err}</p>}
      <button type="submit" className="big">
        Start
      </button>
    </form>
  );
}

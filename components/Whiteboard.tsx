"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

export type WhiteboardHandle = {
  /** PNG data URL, or null when the board is untouched. */
  toDataUrl: () => string | null;
  clear: () => void;
  isEmpty: () => boolean;
};

const COLORS = [
  { c: "#1d2321", name: "Black" },
  { c: "#1d4ed8", name: "Blue" },
  { c: "#1f7a4d", name: "Green" },
  { c: "#b45309", name: "Orange" },
];
const WIDTHS = [
  { w: 2.5, name: "Thin", dot: 6 },
  { w: 5, name: "Medium", dot: 10 },
  { w: 9, name: "Thick", dot: 15 },
];

/**
 * A deliberately small whiteboard: pen, three widths, four colours, eraser,
 * undo. Anything more becomes a drawing app, and the student is here to show
 * their working, not to make art.
 *
 * Strokes are kept as point arrays rather than only painted pixels so undo is
 * real and so the board survives a resize (orientation change mid-assignment is
 * common on a school tablet and losing the work to it would be unforgivable).
 *
 * The canvas itself is transparent so the on-screen graph paper (CSS, behind
 * it) shows through; the eraser removes ink rather than painting white over
 * it. The *export* is composited onto plain white, so the grader always gets
 * the same black-on-white image the accuracy harness measured, whatever the
 * theme looks like.
 */
type Stroke = { color: string; width: number; erase: boolean; pts: Array<[number, number]> };

export const Whiteboard = forwardRef<WhiteboardHandle, { height?: number }>(function Whiteboard(
  { height = 420 },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokes = useRef<Stroke[]>([]);
  const drawing = useRef<Stroke | null>(null);
  const [color, setColor] = useState(COLORS[0].c);
  const [width, setWidth] = useState(WIDTHS[1].w);
  const [erasing, setErasing] = useState(false);
  const [active, setActive] = useState(false);
  const [, forceRender] = useState(0);

  function repaint() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const all = drawing.current ? [...strokes.current, drawing.current] : strokes.current;
    for (const s of all) {
      if (s.pts.length === 0) continue;
      ctx.globalCompositeOperation = s.erase ? "destination-out" : "source-over";
      ctx.beginPath();
      ctx.strokeStyle = s.erase ? "#000" : s.color;
      ctx.lineWidth = s.erase ? s.width * 4 : s.width;
      ctx.moveTo(s.pts[0][0], s.pts[0][1]);
      for (let i = 1; i < s.pts.length; i++) ctx.lineTo(s.pts[i][0], s.pts[i][1]);
      // A single tap should leave a dot, not nothing.
      if (s.pts.length === 1) ctx.lineTo(s.pts[0][0] + 0.1, s.pts[0][1] + 0.1);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  }

  function resize() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.height = `${height}px`;
    repaint();
  }

  useEffect(() => {
    resize();
    const onResize = () => resize();
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height]);

  useImperativeHandle(ref, () => ({
    isEmpty: () => strokes.current.length === 0,
    clear: () => {
      strokes.current = [];
      drawing.current = null;
      repaint();
      forceRender((n) => n + 1);
    },
    toDataUrl: () => {
      const canvas = canvasRef.current;
      if (strokes.current.length === 0 || !canvas) return null;
      // Flatten onto white: the grader reads ink on paper, never the theme.
      const out = document.createElement("canvas");
      out.width = canvas.width;
      out.height = canvas.height;
      const ctx = out.getContext("2d");
      if (!ctx) return null;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(canvas, 0, 0);
      // JPEG would be smaller but line art on white compresses badly and the
      // grader has to read thin pencil strokes, so PNG it is.
      return out.toDataURL("image/png");
    },
  }));

  function pointFrom(e: React.PointerEvent<HTMLCanvasElement>): [number, number] {
    const rect = e.currentTarget.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  const empty = strokes.current.length === 0 && !drawing.current;

  return (
    <div className="board-wrap">
      <div className={`board-frame ${active ? "active" : ""}`}>
        <canvas
          ref={canvasRef}
          className="board"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drawing.current = { color, width, erase: erasing, pts: [pointFrom(e)] };
            setActive(true);
            repaint();
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return;
            drawing.current.pts.push(pointFrom(e));
            repaint();
          }}
          onPointerUp={() => {
            setActive(false);
            if (drawing.current) {
              strokes.current.push(drawing.current);
              drawing.current = null;
              repaint();
              forceRender((n) => n + 1);
            }
          }}
          onPointerCancel={() => {
            setActive(false);
            drawing.current = null;
            repaint();
          }}
          aria-label="Whiteboard for showing your working"
          role="img"
        />
        {empty && (
          <div className="board-hint" aria-hidden>
            <div>
              <span>✏️</span>
              Show your working here — every step counts!
            </div>
          </div>
        )}
      </div>

      <div className="toolbar" role="toolbar" aria-label="Whiteboard tools">
        {COLORS.map(({ c, name }) => (
          <button
            key={c}
            type="button"
            className="swatch"
            style={{ background: c }}
            title={`${name} pen`}
            aria-label={`${name} pen`}
            aria-pressed={!erasing && color === c}
            onClick={() => {
              setColor(c);
              setErasing(false);
            }}
          />
        ))}
        <span className="sep" aria-hidden />
        {WIDTHS.map(({ w, name, dot }) => (
          <button
            key={w}
            type="button"
            className="tool"
            title={name}
            aria-label={name}
            aria-pressed={width === w}
            onClick={() => setWidth(w)}
          >
            <span className="nib" style={{ width: dot, height: dot }} />
          </button>
        ))}
        <span className="sep" aria-hidden />
        <button
          type="button"
          className="tool"
          title="Eraser"
          aria-label="Eraser"
          aria-pressed={erasing}
          onClick={() => setErasing((v) => !v)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M7 21h10" />
            <path d="M5.5 14.5 14 6a2.1 2.1 0 0 1 3 0l2.5 2.5a2.1 2.1 0 0 1 0 3L11 20H8l-2.5-2.5a2.1 2.1 0 0 1 0-3Z" />
            <path d="m9.5 10.5 5 5" />
          </svg>
        </button>
        <button
          type="button"
          className="tool"
          title="Undo"
          disabled={strokes.current.length === 0}
          onClick={() => {
            strokes.current.pop();
            repaint();
            forceRender((n) => n + 1);
          }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 14 4 9l5-5" />
            <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
          </svg>
          <span className="visually-hidden">Undo</span>
        </button>
      </div>
    </div>
  );
});

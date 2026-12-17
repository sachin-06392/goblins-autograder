"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

export type WhiteboardHandle = {
  /** PNG data URL, or null when the board is untouched. */
  toDataUrl: () => string | null;
  clear: () => void;
  isEmpty: () => boolean;
};

const COLORS = ["#1d2321", "#1f7a4d", "#1d4ed8", "#b45309"];
const WIDTHS = [2.5, 5, 9];

/**
 * A deliberately small whiteboard: pen, three widths, four colours, eraser,
 * undo. Anything more becomes a drawing app, and the student is here to show
 * their working, not to make art.
 *
 * Strokes are kept as point arrays rather than only painted pixels so undo is
 * real and so the board survives a resize (orientation change mid-assignment is
 * common on a school tablet and losing the work to it would be unforgivable).
 */
type Stroke = { color: string; width: number; erase: boolean; pts: Array<[number, number]> };

export const Whiteboard = forwardRef<WhiteboardHandle, { height?: number }>(function Whiteboard(
  { height = 420 },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokes = useRef<Stroke[]>([]);
  const drawing = useRef<Stroke | null>(null);
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(WIDTHS[1]);
  const [erasing, setErasing] = useState(false);
  const [, forceRender] = useState(0);

  function repaint() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const all = drawing.current ? [...strokes.current, drawing.current] : strokes.current;
    for (const s of all) {
      if (s.pts.length === 0) continue;
      ctx.beginPath();
      ctx.strokeStyle = s.erase ? "#ffffff" : s.color;
      ctx.lineWidth = s.erase ? s.width * 4 : s.width;
      ctx.moveTo(s.pts[0][0], s.pts[0][1]);
      for (let i = 1; i < s.pts.length; i++) ctx.lineTo(s.pts[i][0], s.pts[i][1]);
      // A single tap should leave a dot, not nothing.
      if (s.pts.length === 1) ctx.lineTo(s.pts[0][0] + 0.1, s.pts[0][1] + 0.1);
      ctx.stroke();
    }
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
      if (strokes.current.length === 0) return null;
      // JPEG would be smaller but line art on white compresses badly and the
      // grader has to read thin pencil strokes, so PNG it is.
      return canvasRef.current?.toDataURL("image/png") ?? null;
    },
  }));

  function pointFrom(e: React.PointerEvent<HTMLCanvasElement>): [number, number] {
    const rect = e.currentTarget.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  return (
    <div>
      <div className="board-frame">
        <canvas
          ref={canvasRef}
          className="board"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drawing.current = { color, width, erase: erasing, pts: [pointFrom(e)] };
            repaint();
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return;
            drawing.current.pts.push(pointFrom(e));
            repaint();
          }}
          onPointerUp={() => {
            if (drawing.current) {
              strokes.current.push(drawing.current);
              drawing.current = null;
              repaint();
              forceRender((n) => n + 1);
            }
          }}
          onPointerCancel={() => {
            drawing.current = null;
            repaint();
          }}
          aria-label="Whiteboard for showing your working"
          role="img"
        />
      </div>

      <div className="tools">
        {COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className="swatch"
            style={{ background: c }}
            aria-label={`Pen colour ${c}`}
            aria-pressed={!erasing && color === c}
            onClick={() => {
              setColor(c);
              setErasing(false);
            }}
          />
        ))}
        <span style={{ width: 1, height: 22, background: "var(--line)" }} aria-hidden />
        {WIDTHS.map((w, i) => (
          <button
            key={w}
            type="button"
            className="ghost"
            aria-pressed={width === w}
            style={{ padding: "6px 11px", fontSize: 13, opacity: width === w ? 1 : 0.65 }}
            onClick={() => setWidth(w)}
          >
            {["Thin", "Medium", "Thick"][i]}
          </button>
        ))}
        <span style={{ width: 1, height: 22, background: "var(--line)" }} aria-hidden />
        <button
          type="button"
          className="ghost"
          aria-pressed={erasing}
          style={{ padding: "6px 11px", fontSize: 13, opacity: erasing ? 1 : 0.65 }}
          onClick={() => setErasing((v) => !v)}
        >
          Eraser
        </button>
        <button
          type="button"
          className="ghost"
          style={{ padding: "6px 11px", fontSize: 13 }}
          disabled={strokes.current.length === 0}
          onClick={() => {
            strokes.current.pop();
            repaint();
            forceRender((n) => n + 1);
          }}
        >
          Undo
        </button>
      </div>
    </div>
  );
});

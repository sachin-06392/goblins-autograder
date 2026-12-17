/**
 * The mascot. One small SVG with a mood per moment of the flow, so a child has
 * a face to react to: a wave on arrival, a pencil while their work is marked,
 * a cheer for a strong score, and a kind face (never a sad one) for a weak one.
 */
export type Mood = "happy" | "think" | "cheer" | "encourage" | "wave";

const INK = "#1c1533";

export function Goblin({
  mood = "happy",
  size = 160,
  bob = false,
  className = "",
  title,
}: {
  mood?: Mood;
  size?: number;
  bob?: boolean;
  className?: string;
  title?: string;
}) {
  const look = mood === "think" ? { dx: 3, dy: -3 } : { dx: 1, dy: 1 };
  return (
    <svg
      viewBox="0 0 200 200"
      width={size}
      height={size}
      className={`goblin ${bob ? "bob" : ""} ${className}`}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {/* arms up for a cheer, behind the head */}
      {mood === "cheer" && (
        <g stroke="var(--goblin-dark)" strokeWidth="13" strokeLinecap="round" fill="none">
          <path d="M66 168 Q40 140 34 104" />
          <path d="M134 168 Q160 140 166 104" />
        </g>
      )}
      {mood === "wave" && (
        <path d="M138 166 Q168 146 172 112" stroke="var(--goblin-dark)" strokeWidth="13" strokeLinecap="round" fill="none" />
      )}

      {/* body */}
      <path d="M58 200 Q58 152 100 150 Q142 152 142 200 Z" fill="var(--goblin-dark)" />
      <ellipse cx="100" cy="186" rx="24" ry="14" fill="var(--goblin)" opacity="0.5" />

      {/* ears */}
      <path d="M54 96 L6 58 Q10 104 52 118 Z" fill="var(--goblin)" />
      <path d="M50 100 L22 76 Q26 102 50 110 Z" fill="var(--goblin-dark)" opacity="0.55" />
      <path d="M146 96 L194 58 Q190 104 148 118 Z" fill="var(--goblin)" />
      <path d="M150 100 L178 76 Q174 102 150 110 Z" fill="var(--goblin-dark)" opacity="0.55" />

      {/* head */}
      <ellipse cx="100" cy="106" rx="58" ry="54" fill="var(--goblin)" />
      <ellipse cx="100" cy="122" rx="40" ry="26" fill="#ffffff" opacity="0.12" />
      {/* tuft */}
      <path d="M88 56 Q92 34 102 50 Q108 32 116 56" fill="none" stroke="var(--goblin-dark)" strokeWidth="6" strokeLinecap="round" />

      {/* eyes */}
      <g className="eye">
        <ellipse cx="78" cy="98" rx="15" ry="16" fill="#fff" />
        <ellipse cx="122" cy="98" rx="15" ry="16" fill="#fff" />
        {mood === "cheer" ? (
          <>
            <path d="M68 100 Q78 88 88 100" stroke={INK} strokeWidth="5" fill="none" strokeLinecap="round" />
            <path d="M112 100 Q122 88 132 100" stroke={INK} strokeWidth="5" fill="none" strokeLinecap="round" />
          </>
        ) : (
          <>
            <circle cx={78 + look.dx} cy={99 + look.dy} r="7.5" fill={INK} />
            <circle cx={122 + look.dx} cy={99 + look.dy} r="7.5" fill={INK} />
            <circle cx={80.5 + look.dx} cy={96 + look.dy} r="2.6" fill="#fff" />
            <circle cx={124.5 + look.dx} cy={96 + look.dy} r="2.6" fill="#fff" />
          </>
        )}
      </g>
      {mood === "think" && (
        <>
          <path d="M64 76 Q77 66 90 73" stroke={INK} strokeWidth="4" fill="none" strokeLinecap="round" />
          <path d="M110 79 Q123 77 136 80" stroke={INK} strokeWidth="4" fill="none" strokeLinecap="round" />
        </>
      )}
      {mood === "encourage" && (
        <>
          <path d="M64 80 Q76 76 90 82" stroke={INK} strokeWidth="4" fill="none" strokeLinecap="round" />
          <path d="M110 82 Q124 76 136 80" stroke={INK} strokeWidth="4" fill="none" strokeLinecap="round" />
        </>
      )}

      {/* cheeks */}
      <circle cx="62" cy="122" r="8" fill="#ff8fa3" opacity="0.55" />
      <circle cx="138" cy="122" r="8" fill="#ff8fa3" opacity="0.55" />

      {/* mouth */}
      {mood === "cheer" ? (
        <g>
          <path d="M78 120 Q100 152 122 120 Z" fill={INK} />
          <path d="M90 136 Q100 146 110 136 Q100 131 90 136 Z" fill="#ff7a8a" />
          <path d="M84 121 L90 121 L87 128 Z" fill="#fff" />
        </g>
      ) : mood === "think" ? (
        <path d="M90 127 Q103 133 114 123" stroke={INK} strokeWidth="4.5" fill="none" strokeLinecap="round" />
      ) : mood === "encourage" ? (
        <path d="M86 126 Q100 136 114 126" stroke={INK} strokeWidth="4.5" fill="none" strokeLinecap="round" />
      ) : (
        <g>
          <path d="M82 121 Q100 140 118 121" stroke={INK} strokeWidth="4.5" fill="none" strokeLinecap="round" />
          <path d="M106 128 L112 127 L109 134 Z" fill="#fff" />
        </g>
      )}

      {/* the pencil, while marking */}
      {mood === "think" && (
        <g className="pencil">
          <rect x="146" y="118" width="12" height="52" rx="3" fill="#ffb020" transform="rotate(28 152 144)" />
          <path d="M164 168 L172 184 L158 178 Z" fill="#f5d0a9" transform="rotate(0)" />
          <rect x="146" y="114" width="12" height="9" rx="2" fill="#ff7a8a" transform="rotate(28 152 144)" />
          <circle cx="150" cy="172" r="11" fill="var(--goblin-dark)" />
        </g>
      )}
    </svg>
  );
}

/** The small square logo mark for the header. */
export function GoblinMark() {
  return (
    <svg viewBox="0 0 48 48" className="mark" aria-hidden>
      <rect width="48" height="48" rx="14" fill="var(--primary)" />
      <path d="M13 23 L3 15 Q4 26 13 28 Z" fill="var(--goblin)" />
      <path d="M35 23 L45 15 Q44 26 35 28 Z" fill="var(--goblin)" />
      <ellipse cx="24" cy="26" rx="13" ry="12" fill="var(--goblin)" />
      <circle cx="19" cy="24" r="3.6" fill="#fff" />
      <circle cx="29" cy="24" r="3.6" fill="#fff" />
      <circle cx="19.5" cy="24.5" r="1.8" fill={INK} />
      <circle cx="29.5" cy="24.5" r="1.8" fill={INK} />
      <path d="M19 30 Q24 34 29 30" stroke={INK} strokeWidth="1.8" fill="none" strokeLinecap="round" />
    </svg>
  );
}

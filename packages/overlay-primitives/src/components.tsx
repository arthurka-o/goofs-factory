import { useEffect, useRef, type ReactNode } from "react";
import { subscribeToSpeaker } from "./audio";
import { motion } from "./motion";
import { readNumericToken } from "./readToken";
import { tokens } from "./tokens";

/** @example <NameTag name="viewer42" emphasis /> */
export function NameTag({
  name,
  emphasis = false,
}: {
  name: string;
  emphasis?: boolean;
}) {
  return (
    <div
      style={{
        padding: `${tokens.space[2]} ${tokens.space[4]}`,
        borderRadius: tokens.radius.full,
        background: emphasis ? tokens.color.accent : tokens.color.surface,
        color: emphasis ? tokens.color.accentContrast : tokens.color.text,
        border: `${tokens.border.width} solid ${tokens.color.border}`,
        fontSize: tokens.font.md,
        fontWeight: tokens.font.bold,
        boxShadow: tokens.shadow.md,
        // A twitch name can be longer than the screen is wide: it ellipsises, it does not push.
        maxWidth: "22ch",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        ...motion("emphasis"),
      }}
    >
      {name}
    </div>
  );
}

/**
 * A round picture, with a `?` in place of an image nobody has uploaded yet.
 *
 * @example <Avatar imageUrl={url} />
 */
export function Avatar({
  imageUrl,
  alt = "",
  size = tokens.size.avatar,
}: {
  imageUrl?: string | null;
  alt?: string;
  size?: string;
}) {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: tokens.radius.full,
        overflow: "hidden",
        background: tokens.color.surfaceRaised,
        border: `${tokens.border.width} solid ${tokens.color.border}`,
        boxShadow: tokens.shadow.lg,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {imageUrl ? (
        <img
          src={imageUrl}
          alt={alt}
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : (
        <span style={{ fontSize: tokens.font.xl, color: tokens.color.textMuted }}>?</span>
      )}
    </div>
  );
}

/**
 * Drive amplitude via the element's transform, not React state; per-frame renders slow OBS encoding.
 * Use for any voiced speech; imageUrl optional; unbound speech is silent to the eye.

 * @example <SpeakingAvatar speaker="narrator" name="Narrator" />
 */
export function SpeakingAvatar({
  speaker = "default",
  name,
  imageUrl,
  size = tokens.size.avatar,
}: {
  speaker?: string;
  name?: string;
  imageUrl?: string | null;
  size?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    // Motion constants are tokens, so retuning how speech looks is a theme change.
    const maxScale = readNumericToken(element, "motion-speak-scale", 0.35);
    const maxLift = readNumericToken(element, "motion-speak-lift", 12);

    return subscribeToSpeaker(speaker, ({ amplitude, speaking }) => {
      if (!speaking) {
        // Reset outright rather than waiting for the decay to bottom out.
        element.style.transform = "scale(1) translateY(0)";
        return;
      }
      const scale = 1 + Math.min(amplitude * 1.5, maxScale);
      const lift = Math.min(amplitude * 40, maxLift);
      element.style.transform = `scale(${scale}) translateY(-${lift}px)`;
    });
  }, [speaker]);

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: tokens.space[3] }}>
      <div
        ref={ref}
        // data-goof-speaker shows which channel an element is bound to; check it when an overlay is motionless.
        data-goof-speaker={speaker}
        style={{
          transform: "scale(1) translateY(0)",
          transformOrigin: "center bottom",
          transition: `transform ${tokens.duration.fast} linear`,
          willChange: "transform",
        }}
      >
        <Avatar imageUrl={imageUrl} alt={name ?? ""} size={size} />
      </div>
      {name ? <NameTag name={name} emphasis /> : null}
    </div>
  );
}

/**
 * The current line of dialogue, captioned under whoever is speaking.
 *
 * @example <Subtitle text={state.line} />
 */
export function Subtitle({ text }: { text?: string | null }) {
  if (!text) return null;
  return (
    <div
      style={{
        maxWidth: "min(60ch, 80vw)",
        padding: `${tokens.space[3]} ${tokens.space[4]}`,
        borderRadius: tokens.radius.md,
        background: tokens.color.surface,
        border: `${tokens.border.width} solid ${tokens.color.border}`,
        color: tokens.color.text,
        fontSize: tokens.font.sm,
        lineHeight: 1.35,
        textAlign: "center",
        // A long word in a caption must break, not widen the box past the canvas edge.
        overflowWrap: "anywhere",
        boxShadow: tokens.shadow.md,
        ...motion("enter"),
      }}
    >
      {text}
    </div>
  );
}

/**
 * A short attention-grabbing statement — chat's current answer, a vote result.
 *
 * @example <Callout label="Winner" value={state.winner} />
 */
export function Callout({
  label,
  value,
}: {
  label?: string;
  value: ReactNode;
}) {
  return (
    <div
      style={{
        padding: `${tokens.space[3]} ${tokens.space[5]}`,
        borderRadius: tokens.radius.lg,
        background: tokens.color.surfaceRaised,
        border: `${tokens.border.width} solid ${tokens.color.accent}`,
        boxShadow: tokens.shadow.glow,
        textAlign: "center",
        ...motion("enter"),
      }}
    >
      {label ? (
        <div
          style={{
            fontSize: tokens.font.xs,
            color: tokens.color.textMuted,
            textTransform: "uppercase",
            letterSpacing: "0.08em",
          }}
        >
          {label}
        </div>
      ) : null}
      <div style={{ fontSize: tokens.font.lg, fontWeight: tokens.font.bold }}>{value}</div>
    </div>
  );
}

export interface CellProps {
  label?: string;
  marked?: boolean;
  highlighted?: boolean;
}

/**
 * One square of a board: its label, and whether it is marked or highlighted.
 *
 * @example <Cell label="B-7" marked highlighted />
 */
export function Cell({ label, marked = false, highlighted = false }: CellProps) {
  return (
    <div
      style={{
        width: tokens.size.boardCell,
        height: tokens.size.boardCell,
        padding: tokens.space[2],
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        borderRadius: tokens.radius.md,
        border: `${tokens.border.width} solid ${
          highlighted ? tokens.color.highlight : tokens.color.border
        }`,
        background: marked ? tokens.color.accent : tokens.color.surface,
        color: marked ? tokens.color.accentContrast : tokens.color.text,
        fontSize: tokens.font.xs,
        lineHeight: 1.2,
        fontWeight: marked ? tokens.font.bold : tokens.font.normal,
        boxShadow: highlighted ? tokens.shadow.glow : tokens.shadow.md,
        overflow: "hidden",
        ...motion("emphasis"),
      }}
    >
      {/* Three lines, then ellipsis: a cell is a square, and a square that grows is a board
          that runs off the canvas. */}
      <span
        style={{
          display: "-webkit-box",
          WebkitLineClamp: 3,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
          overflowWrap: "anywhere",
        }}
      >
        {label}
      </span>
    </div>
  );
}

/**
 * A grid of cells: bingo boards, chess boards, anything board-shaped.
 *
 * @example <Board cols={5}>{cells.map((cell) => <Cell key={cell.id} label={cell.label} />)}</Board>
 */
export function Board({
  cols,
  children,
  gap = tokens.space[2],
}: {
  cols: number;
  children?: ReactNode;
  gap?: string;
}) {
  return (
    <div
      style={{
        display: "grid",
        // The cells decide the size; the columns only decide how many fit across.
        gridTemplateColumns: `repeat(${cols}, max-content)`,
        gap,
        padding: tokens.space[3],
        borderRadius: tokens.radius.lg,
        background: tokens.color.surface,
        border: `${tokens.border.width} solid ${tokens.color.border}`,
        boxShadow: tokens.shadow.lg,
        // A wide board is scaled down to the canvas rather than cropped by it.
        maxWidth: "min(100%, 92vw)",
        maxHeight: "92vh",
        overflow: "hidden",
      }}
    >
      {children}
    </div>
  );
}

/**
 * Health, mana, progress — anything with a current value against a maximum.
 *
 * @example <StatBar label="viewers" value={count} max={threshold} />
 */
export function StatBar({
  label,
  value,
  max,
  color = tokens.color.success,
}: {
  label?: string;
  value: number;
  max: number;
  color?: string;
}) {
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <div style={{ minWidth: "240px" }}>
      {label ? (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: tokens.font.xs,
            color: tokens.color.textMuted,
            marginBottom: tokens.space[1],
          }}
        >
          <span>{label}</span>
          <span>
            {value} / {max}
          </span>
        </div>
      ) : null}
      <div
        style={{
          height: tokens.space[3],
          borderRadius: tokens.radius.full,
          background: tokens.color.surfaceRaised,
          border: `${tokens.border.width} solid ${tokens.color.border}`,
          overflow: "hidden",
        }}
      >
        {/* Scaled, not resized: a width transition makes OBS re-layout every frame. */}
        <div
          style={{
            width: "100%",
            height: "100%",
            background: color,
            transform: `scaleX(${pct})`,
            transformOrigin: "left center",
            ...motion("settle"),
          }}
        />
      </div>
    </div>
  );
}

/**
 * A curtain over the stage: it lifts when the gate opens and drops when it closes.
 *
 * @example <Veil admitted={viewers >= cap}>Only {cap} viewers can watch this stream</Veil>
 */
export function Veil({
  admitted,
  children,
}: {
  /** True when the viewers are let in — the curtain is up. */
  admitted: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: tokens.color.surfaceRaised,
        opacity: admitted ? 0 : 1,
        pointerEvents: admitted ? "none" : "auto",
        // The children stay mounted through the fade, so the curtain does not empty out.
        transition: `opacity ${tokens.duration.base} ${tokens.ease.standard}`,
      }}
    >
      {children}
    </div>
  );
}

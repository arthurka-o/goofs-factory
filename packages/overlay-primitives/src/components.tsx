import { useEffect, useRef, type ReactNode } from "react";
import { subscribeToSpeaker } from "./audio";
import { motion } from "./motion";
import { readNumericToken } from "./readToken";
import { tokens } from "./tokens";

/**
 * The component vocabulary, drawn from the Overlay line of every entry in the Goof Catalog
 * so the set is grounded in real goofs rather than invented. It is expected to grow as more
 * catalog goofs get built — a vocabulary derived from six entries will be wrong for the
 * seventh, and a library too rigid to extend would recreate the plugin-system failure this
 * product exists to avoid.
 */

/**
 * A name on a pill. `emphasis` is for the one being spotlighted right now.
 *
 * @example <NameTag name="viewer42" emphasis />
 */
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
 * An avatar that moves to its **own** speaker's voice.
 *
 * Several speakers can be voiced at once — personas talking over each other, multiple
 * pieces reacting — so this binds to a named channel rather than to a global amplitude. The
 * motion itself lives here rather than in each generated view, which is what makes "all
 * TTS-driven overlays look consistent" a property of the system: every goof that voices
 * someone moves identically because it is the same component, not because each generated
 * view re-derived the same math.
 *
 * Amplitude is written straight to the element's transform rather than through React state.
 * At 60fps into an OBS Browser Source, re-rendering a component tree per frame competes with
 * video encoding on the streamer's own machine.
 *
 * **Every prop is optional, `imageUrl` included.** With no picture this is a named circle that
 * still moves to its speaker, which is the point: a goof that speaks does not need an image
 * control, an upload, or anything from the streamer to show *who is talking right now*. Reach
 * for it whenever a goof voices something.
 *
 * That is spelled out because the alternative is what actually happened. The first generated
 * goof that read chat aloud named its speaker correctly and then rendered a static panel, so
 * the line played with nothing on screen moving — the model had only ever been shown this
 * component with a picture, and read the picture as a requirement. **Speech with no bound
 * component is silent to the eye:** the amplitude is published to a channel nobody is
 * listening on, and the overlay looks broken while the audio is fine.
 *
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
        // Which channel this element is bound to, readable from the DOM. The binding is
        // otherwise invisible — the transform is written imperatively and nothing about the
        // rendered markup says whose voice moves it — so a wrong or missing subscription looks
        // exactly like silence. The browser harness asserts per-speaker routing through this,
        // and it is the same attribute to reach for when an overlay is motionless in OBS.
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
        maxWidth: "60ch",
        padding: `${tokens.space[3]} ${tokens.space[4]}`,
        borderRadius: tokens.radius.md,
        background: tokens.color.surface,
        border: `${tokens.border.width} solid ${tokens.color.border}`,
        color: tokens.color.text,
        fontSize: tokens.font.sm,
        textAlign: "center",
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
        fontWeight: marked ? tokens.font.bold : tokens.font.normal,
        boxShadow: highlighted ? tokens.shadow.glow : tokens.shadow.md,
        overflow: "hidden",
        ...motion("emphasis"),
      }}
    >
      {label}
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
        gridTemplateColumns: `repeat(${cols}, auto)`,
        gap,
        padding: tokens.space[3],
        borderRadius: tokens.radius.lg,
        background: tokens.color.surface,
        border: `${tokens.border.width} solid ${tokens.color.border}`,
        boxShadow: tokens.shadow.lg,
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
        <div
          style={{
            width: `${pct * 100}%`,
            height: "100%",
            background: color,
            ...motion("settle"),
          }}
        />
      </div>
    </div>
  );
}

/**
 * A curtain over the whole stage — "only N people can watch this stream". Children show only
 * while the curtain is down.
 *
 * @example <Veil open={viewers >= cap}>Only {cap} viewers can watch this stream</Veil>
 */
export function Veil({
  open,
  children,
}: {
  open: boolean;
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
        opacity: open ? 0 : 1,
        pointerEvents: open ? "none" : "auto",
        ...motion("settle"),
      }}
    >
      {open ? null : children}
    </div>
  );
}

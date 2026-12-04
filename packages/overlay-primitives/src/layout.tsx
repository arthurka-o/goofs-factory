import type { CSSProperties, ReactNode } from "react";
import { tokens } from "./tokens";

/**
 * An OBS canvas is a known-size, transparent stage whose regions the streamer has already
 * spent on webcam, gameplay, and chat. So views position through anchors and safe areas,
 * never absolute coordinates: generated code stops guessing pixel offsets, and repositioning
 * a goof on stream becomes a setting the streamer changes rather than a code change.
 */
export type AnchorPoint =
  | "top-left"
  | "top-center"
  | "top-right"
  | "center-left"
  | "center"
  | "center-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

const ANCHOR_POSITION: Record<AnchorPoint, CSSProperties> = {
  "top-left": { top: 0, left: 0, alignItems: "flex-start", justifyContent: "flex-start" },
  "top-center": { top: 0, left: 0, right: 0, alignItems: "center", justifyContent: "flex-start" },
  "top-right": { top: 0, right: 0, alignItems: "flex-end", justifyContent: "flex-start" },
  "center-left": { top: 0, bottom: 0, left: 0, alignItems: "flex-start", justifyContent: "center" },
  center: { inset: 0, alignItems: "center", justifyContent: "center" },
  "center-right": { top: 0, bottom: 0, right: 0, alignItems: "flex-end", justifyContent: "center" },
  "bottom-left": { bottom: 0, left: 0, alignItems: "flex-start", justifyContent: "flex-end" },
  "bottom-center": { bottom: 0, left: 0, right: 0, alignItems: "center", justifyContent: "flex-end" },
  "bottom-right": { bottom: 0, right: 0, alignItems: "flex-end", justifyContent: "flex-end" },
};

/**
 * The root every view renders into.
 *
 * `background: transparent` and `overflow: hidden` are set explicitly rather than inherited:
 * OBS's Browser Source defaults do not reliably reach child elements, and a stray scrollbar
 * or opaque backdrop on stream is a confusing thing to debug live.
 *
 * @example <Stage><Anchor at="bottom-right"><NameTag name={state.winner} /></Anchor></Stage>
 */
export function Stage({ children }: { children?: ReactNode }) {
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        overflow: "hidden",
        background: tokens.color.bg,
        color: tokens.color.text,
        fontFamily: tokens.font.family,
        fontWeight: tokens.font.normal,
      }}
    >
      {children}
    </div>
  );
}

/**
 * Pins its children to one point of the stage, inside the safe area.
 *
 * @example <Anchor at="top-center"><NameTag name="viewer42" /></Anchor>
 */
export function Anchor({
  at,
  children,
}: {
  at: AnchorPoint;
  children?: ReactNode;
}) {
  return (
    <div
      style={{
        position: "absolute",
        display: "flex",
        flexDirection: "column",
        padding: tokens.size.safeArea,
        pointerEvents: "none",
        ...ANCHOR_POSITION[at],
      }}
    >
      {children}
    </div>
  );
}

/**
 * Lays its children out in a row or a column.
 *
 * @example <Stack direction="row" gap="8px">{items}</Stack>
 */
export function Stack({
  direction = "column",
  gap = tokens.space[3],
  align = "center",
  children,
}: {
  direction?: "row" | "column";
  gap?: string;
  align?: CSSProperties["alignItems"];
  children?: ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: direction,
        gap,
        alignItems: align,
      }}
    >
      {children}
    </div>
  );
}

/**
 * A generic framed surface, for whatever the component vocabulary doesn't cover yet.
 *
 * @example <Panel>{content}</Panel>
 */
export function Panel({
  children,
  padding = tokens.space[4],
}: {
  children?: ReactNode;
  padding?: string;
}) {
  return (
    <div
      style={{
        background: tokens.color.surface,
        border: `${tokens.border.width} solid ${tokens.color.border}`,
        borderRadius: tokens.radius.lg,
        boxShadow: tokens.shadow.lg,
        padding,
        backdropFilter: "blur(8px)",
      }}
    >
      {children}
    </div>
  );
}

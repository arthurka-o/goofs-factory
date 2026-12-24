import type { CSSProperties, ReactNode } from "react";
import type {
  ColorToken,
  FontSizeToken,
  FontWeightToken,
  Length,
  RadiusToken,
  ShadowToken,
  Space,
  Tone,
} from "./tokens.js";

/** Root scaling box. The stage keeps the OBS alpha channel: the background stays transparent by default. */
export interface StageProps {
  width?: number;
  height?: number;
  fit?: "contain" | "cover" | "fill" | "none";
  background?: ColorToken | "transparent";
  safeArea?: boolean;
  children?: ReactNode;
}

/** Absolute full-bleed stacking layer. */
export interface LayerProps {
  z?: number;
  style?: CSSProperties;
  className?: string;
  children?: ReactNode;
}

export type AnchorPosition =
  | "top-left"
  | "top"
  | "top-right"
  | "left"
  | "center"
  | "right"
  | "bottom-left"
  | "bottom"
  | "bottom-right";

/** Positions its children against one edge of the stage. */
export interface AnchorProps {
  to: AnchorPosition;
  inset?: Space;
  children?: ReactNode;
}

/** Generic box every other primitive builds on. */
export interface BoxProps {
  padding?: Space;
  margin?: Space;
  background?: ColorToken | "transparent";
  radius?: RadiusToken;
  border?: ColorToken | false;
  shadow?: ShadowToken;
  width?: Length;
  height?: Length;
  children?: ReactNode;
}

export type StackDirection = "row" | "column";
export type StackAlign = "start" | "center" | "end" | "stretch";
export type StackJustify = "start" | "center" | "end" | "between" | "around";

/** Flex layout. */
export interface StackProps {
  direction?: StackDirection;
  gap?: Space;
  align?: StackAlign;
  justify?: StackJustify;
  wrap?: boolean;
  children?: ReactNode;
}

/** `Stack` with row defaults. */
export interface RowProps {
  gap?: Space;
  align?: StackAlign;
  justify?: StackJustify;
  wrap?: boolean;
  children?: ReactNode;
}

/** Grid layout. `columns` above 24 is clamped at runtime. */
export interface GridProps {
  columns: number | string;
  rows?: number | string;
  gap?: Space;
  align?: "start" | "center" | "stretch";
  children?: ReactNode;
}

/** Flexible gap. */
export interface SpacerProps {
  size?: Space;
  grow?: boolean;
}

/** Hairline separator. */
export interface DividerProps {
  orientation?: "horizontal" | "vertical";
  inset?: Space;
  color?: ColorToken;
  thickness?: number;
}

export type TextElement = "h1" | "h2" | "h3" | "p" | "span" | "div";

/** Text run. */
export interface TextProps {
  as?: TextElement;
  size?: FontSizeToken;
  weight?: FontWeightToken;
  color?: ColorToken;
  align?: "left" | "center" | "right";
  maxLines?: number;
  uppercase?: boolean;
  shadow?: boolean;
  tabular?: boolean;
  children?: ReactNode;
}

/** 16x16 viewBox line glyph. */
export interface IconProps {
  name: string;
  size?: number;
  color?: ColorToken;
  strokeWidth?: number;
}

/** Raised surface with an optional accent bar. */
export interface CardProps {
  padding?: Space;
  radius?: RadiusToken;
  background?: ColorToken;
  border?: ColorToken | false;
  shadow?: ShadowToken;
  accentBar?: ColorToken | false;
  children?: ReactNode;
}

/** Small tag. */
export interface BadgeProps {
  tone?: Tone;
  size?: "sm" | "md";
  children?: ReactNode;
}

/** Manifest asset. Bytes arrive over the bridge and become an in-iframe blob URL. */
export interface ImageProps {
  asset: string;
  alt?: string;
  fit?: "cover" | "contain";
  width?: Length;
  height?: Length;
  radius?: RadiusToken;
  children?: ReactNode;
}

/** Circular identity. */
export interface AvatarProps {
  asset?: string;
  name?: string;
  size?: number;
  speaking?: boolean;
  ringColor?: ColorToken;
  fallbackColor?: ColorToken;
  children?: ReactNode;
}

/** Number with a label. */
export interface StatProps {
  label: ReactNode;
  value: number | string;
  delta?: number;
  suffix?: string;
  tone?: Tone;
  size?: FontSizeToken;
  children?: ReactNode;
}

/** Bounded progress track. */
export interface ProgressBarProps {
  value: number;
  max?: number;
  min?: number;
  tone?: Tone;
  showValue?: boolean;
  label?: ReactNode;
  animated?: boolean;
  size?: number;
}

export interface BarChartDatum {
  key: string;
  label: string;
  value: number;
  color?: ColorToken;
}

/** DOM bar chart. Scene-scale charts are `SceneCanvas` batches. */
export interface BarChartProps {
  data: BarChartDatum[];
  max?: number;
  height?: number;
  showAxis?: boolean;
  children?: ReactNode;
}

/** Compact trend line. */
export interface SparklineProps {
  values: number[];
  width?: number;
  height?: number;
  stroke?: ColorToken;
  fill?: boolean;
  min?: number;
  max?: number;
  children?: ReactNode;
}

/** Pure display of a logic-time value. */
export interface TimerProps {
  remainingMs: number;
  totalMs?: number;
  label?: ReactNode;
  urgentBelowMs?: number;
  format?: "clock" | "seconds";
  paused?: boolean;
}

export interface ChatMessageItem {
  id: string;
  author: string;
  body: string;
  tone?: Tone;
  badge?: string;
  at?: number;
}

/** Chat tail. Only the changed rows re-render. */
export interface ChatListProps {
  messages: ChatMessageItem[];
  max?: number;
  dense?: boolean;
  empty?: ReactNode;
  children?: ReactNode;
}

/** Transparent placeholder for the privileged scene canvas. */
export interface SceneCanvasProps {
  sceneId: string;
  fit?: "contain" | "cover" | "stretch";
  z?: number;
  visible?: boolean;
  pointerEvents?: boolean;
  children?: ReactNode;
}

/** Declarative hint for a logic-simulated sprite batch. */
export interface SpriteLayerProps {
  sceneId: string;
  count?: number;
  atlas?: string;
  blend?: "normal" | "add";
  children?: ReactNode;
}

/** Pure visual recipe. No entity identity, no outcome. */
export interface ConfettiProps {
  preset?: "confetti" | "snow" | "rain" | "starfield" | "fireflies";
  count?: number;
  seed?: number;
  intensity?: number;
  children?: ReactNode;
}

/** Proxy to the host audio engine. The iframe never touches WebAudio. */
export interface AudioPlayerProps {
  cue: string;
  volume?: number;
  loop?: boolean;
  autoplay?: boolean;
  fadeMs?: number;
  onEnd?: () => void;
  children?: ReactNode;
}

/** Camera feed. It renders only with an explicit host capability grant. */
export interface WebcamFrameProps {
  source?: string;
  width?: number;
  height?: number;
  radius?: RadiusToken;
  border?: ColorToken | false;
  mirror?: boolean;
  placeholder?: ReactNode;
  children?: ReactNode;
}

export interface ListItem {
  key: string;
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  tone?: Tone;
}

/** Vertical list of rows. */
export interface ListProps {
  items: ListItem[];
  dense?: boolean;
  empty?: ReactNode;
  maxItems?: number;
  children?: ReactNode;
}

export interface TableColumn {
  key: string;
  header: ReactNode;
  width?: Length;
  align?: "left" | "center" | "right";
}

export interface TableRow {
  key: string;
  cells: Record<string, ReactNode>;
}

/** Tabular rows. The host caps columns at 16 and rows at 200. */
export interface TableProps {
  columns: TableColumn[];
  rows: TableRow[];
  empty?: ReactNode;
  maxRows?: number;
  children?: ReactNode;
}

/** Label and value pair. */
export interface KeyValueProps {
  label: ReactNode;
  value: ReactNode;
  align?: "left" | "right";
  children?: ReactNode;
}

export interface ScoreboardRow {
  key: string;
  name: ReactNode;
  score: number;
  place?: number;
}

/** Ranked list. */
export interface ScoreboardProps {
  rows: ScoreboardRow[];
  maxRows?: number;
  highlightFirst?: boolean;
  children?: ReactNode;
}

export interface DrawingProps {
  width: number;
  height: number;
  viewBox?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

export type DrawingPaint = ColorToken | "none" | {
  colors: readonly ColorToken[];
  angle?: number;
  radial?: boolean;
};

export interface InkProps {
  x?: number;
  y?: number;
  rotate?: number;
  opacity?: number;
  fill?: DrawingPaint;
  stroke?: DrawingPaint;
  strokeWidth?: number;
  shadow?: { color: ColorToken; x?: number; y?: number; blur?: number };
}

export type ShapeProps = InkProps & (
  | { kind: "rect"; width: number; height: number; radius?: number }
  | { kind: "circle"; r: number }
  | { kind: "ellipse"; rx: number; ry: number }
  | { kind: "star"; r: number; points?: number; innerR?: number }
  | { kind: "arc"; r: number; start?: number; sweep: number }
  | { kind: "polygon" | "polyline"; points: string }
  | { kind: "path"; d: string }
);

export interface ArtTextProps extends InkProps {
  size?: FontSizeToken | number;
  weight?: FontWeightToken | number;
  mono?: boolean;
  italic?: boolean;
  spacing?: number;
  anchor?: "start" | "middle" | "end";
  path?: string;
  children: string | number;
}

export interface MotionFrame {
  x?: number;
  y?: number;
  rotate?: number;
  scale?: number;
  opacity?: number;
}

export interface MotionProps {
  show?: boolean;
  trigger?: string | number | boolean;
  frames?: readonly MotionFrame[];
  exit?: MotionFrame;
  shake?: number;
  durationMs?: number;
  delayMs?: number;
  staggerMs?: number;
  index?: number;
  easing?: "out" | "inOut" | "linear" | "spring";
  loop?: boolean;
  children?: ReactNode;
}

/** One burst per mount or trigger change. false clears it. Other props are sampled at launch. */
export interface ParticlesProps {
  trigger?: number | string | boolean;
  seed?: number;
  count?: number;
  durationMs?: number;
  /** Origin and attraction target are fractions of the containing box, from top left. */
  x?: number;
  y?: number;
  /** Clockwise degrees from right; spread is the full cone angle. */
  angle?: number;
  spread?: number;
  /** Maximum px/s; gravity and attraction strength are px/s². */
  speed?: number;
  gravity?: number;
  /** Edge restitution 0–1. Omit for free flight. */
  bounce?: number;
  attract?: { x: number; y: number; strength: number };
  size?: number;
  colors?: readonly (ColorToken | `#${string}`)[];
  /** Custom polygon: 3–16 local [x,y] points in -1…1. */
  shape?: "circle" | "square" | "spark" | readonly (readonly [number, number])[];
  /** Number of previous simulation steps to trace (0–12). */
  trail?: number;
}

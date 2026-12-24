<!-- Generated from SDK declarations and protocol metadata. -->
# Overlay component contracts
Import components from @goofs/overlay-primitives and types with import type from @goofs/goof-sdk.
Use each component's Props below. Required fields have no ?. Choose token keys from the referenced interfaces.
The workspace contains the goof, while these declarations describe its installed dependencies.
```ts
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export interface ViewProps<S = JsonValue> { readonly state: Readonly<S>; readonly controls?: Readonly<Record<string, JsonValue>>; }
export interface OverlayColorTokens { bg: string; bgDeep: string; surface: string; surfaceAlt: string; overlay: string; text: string; textMuted: string; textFaint: string; textInverse: string; accent: string; accentText: string; accentHover: string; border: string; borderMuted: string; borderStrong: string; focus: string; ok: string; warn: string; danger: string; info: string; track: string; }
export type ColorToken = keyof OverlayColorTokens;
export interface StageProps { width?: number; height?: number; fit?: "contain" | "cover" | "fill" | "none"; background?: ColorToken | "transparent"; safeArea?: boolean; children?: ReactNode; }
export interface LayerProps { z?: number; style?: CSSProperties; className?: string; children?: ReactNode; }
export type AnchorPosition = | "top-left" | "top" | "top-right" | "left" | "center" | "right" | "bottom-left" | "bottom" | "bottom-right";
export interface OverlaySpaceTokens { none: number; xxs: number; xs: number; sm: number; md: number; lg: number; xl: number; xxl: number; xxxl: number; }
export type SpaceToken = keyof OverlaySpaceTokens;
export type Space = SpaceToken | number;
export interface AnchorProps { to: AnchorPosition; inset?: Space; children?: ReactNode; }
export interface OverlayRadiusTokens { none: number; xs: number; sm: number; md: number; lg: number; xl: number; pill: number; }
export type RadiusToken = keyof OverlayRadiusTokens;
export interface OverlayShadowTokens { none: string; sm: string; lg: string; }
export type ShadowToken = keyof OverlayShadowTokens;
export type Length = number | string;
export interface BoxProps { padding?: Space; margin?: Space; background?: ColorToken | "transparent"; radius?: RadiusToken; border?: ColorToken | false; shadow?: ShadowToken; width?: Length; height?: Length; children?: ReactNode; }
export type StackDirection = "row" | "column";
export type StackAlign = "start" | "center" | "end" | "stretch";
export type StackJustify = "start" | "center" | "end" | "between" | "around";
export interface StackProps { direction?: StackDirection; gap?: Space; align?: StackAlign; justify?: StackJustify; wrap?: boolean; children?: ReactNode; }
export interface RowProps { gap?: Space; align?: StackAlign; justify?: StackJustify; wrap?: boolean; children?: ReactNode; }
export interface GridProps { columns: number | string; rows?: number | string; gap?: Space; align?: "start" | "center" | "stretch"; children?: ReactNode; }
export interface SpacerProps { size?: Space; grow?: boolean; }
export interface DividerProps { orientation?: "horizontal" | "vertical"; inset?: Space; color?: ColorToken; thickness?: number; }
export type TextElement = "h1" | "h2" | "h3" | "p" | "span" | "div";
export interface OverlayFontTokens { family: string; mono: string; size: { xs: number; sm: number; md: number; lg: number; xl: number; xxl: number; xxxl: number; display: number; }; weight: { regular: number; medium: number; bold: number; }; lineHeight: { tight: number; normal: number; relaxed: number; }; }
export type FontSizeToken = keyof OverlayFontTokens["size"];
export type FontWeightToken = keyof OverlayFontTokens["weight"];
export interface TextProps { as?: TextElement; size?: FontSizeToken; weight?: FontWeightToken; color?: ColorToken; align?: "left" | "center" | "right"; maxLines?: number; uppercase?: boolean; shadow?: boolean; tabular?: boolean; children?: ReactNode; }
export interface IconProps { name: string; size?: number; color?: ColorToken; strokeWidth?: number; }
export interface CardProps { padding?: Space; radius?: RadiusToken; background?: ColorToken; border?: ColorToken | false; shadow?: ShadowToken; accentBar?: ColorToken | false; children?: ReactNode; }
export type Tone = "neutral" | "accent" | "ok" | "warn" | "danger";
export interface BadgeProps { tone?: Tone; size?: "sm" | "md"; children?: ReactNode; }
export interface ImageProps { asset: string; alt?: string; fit?: "cover" | "contain"; width?: Length; height?: Length; radius?: RadiusToken; children?: ReactNode; }
export interface AvatarProps { asset?: string; name?: string; size?: number; speaking?: boolean; ringColor?: ColorToken; fallbackColor?: ColorToken; children?: ReactNode; }
export interface StatProps { label: ReactNode; value: number | string; delta?: number; suffix?: string; tone?: Tone; size?: FontSizeToken; children?: ReactNode; }
export interface ProgressBarProps { value: number; max?: number; min?: number; tone?: Tone; showValue?: boolean; label?: ReactNode; animated?: boolean; size?: number; }
export interface BarChartDatum { key: string; label: string; value: number; color?: ColorToken; }
export interface BarChartProps { data: BarChartDatum[]; max?: number; height?: number; showAxis?: boolean; children?: ReactNode; }
export interface SparklineProps { values: number[]; width?: number; height?: number; stroke?: ColorToken; fill?: boolean; min?: number; max?: number; children?: ReactNode; }
export interface TimerProps { remainingMs: number; totalMs?: number; label?: ReactNode; urgentBelowMs?: number; format?: "clock" | "seconds"; paused?: boolean; }
export interface ScoreboardRow { key: string; name: ReactNode; score: number; place?: number; }
export interface ScoreboardProps { rows: ScoreboardRow[]; maxRows?: number; highlightFirst?: boolean; children?: ReactNode; }
export interface KeyValueProps { label: ReactNode; value: ReactNode; align?: "left" | "right"; children?: ReactNode; }
export interface ChatMessageItem { id: string; author: string; body: string; tone?: Tone; badge?: string; at?: number; }
export interface ChatListProps { messages: ChatMessageItem[]; max?: number; dense?: boolean; empty?: ReactNode; children?: ReactNode; }
export interface ListItem { key: string; leading?: ReactNode; title: ReactNode; subtitle?: ReactNode; trailing?: ReactNode; tone?: Tone; }
export interface ListProps { items: ListItem[]; dense?: boolean; empty?: ReactNode; maxItems?: number; children?: ReactNode; }
export interface TableColumn { key: string; header: ReactNode; width?: Length; align?: "left" | "center" | "right"; }
export interface TableRow { key: string; cells: Record<string, ReactNode>; }
export interface TableProps { columns: TableColumn[]; rows: TableRow[]; empty?: ReactNode; maxRows?: number; children?: ReactNode; }
export interface SceneCanvasProps { sceneId: string; fit?: "contain" | "cover" | "stretch"; z?: number; visible?: boolean; pointerEvents?: boolean; children?: ReactNode; }
export interface SpriteLayerProps { sceneId: string; count?: number; atlas?: string; blend?: "normal" | "add"; children?: ReactNode; }
export interface ConfettiProps { preset?: "confetti" | "snow" | "rain" | "starfield" | "fireflies"; count?: number; seed?: number; intensity?: number; children?: ReactNode; }
export interface AudioPlayerProps { cue: string; volume?: number; loop?: boolean; autoplay?: boolean; fadeMs?: number; onEnd?: () => void; children?: ReactNode; }
export interface WebcamFrameProps { source?: string; width?: number; height?: number; radius?: RadiusToken; border?: ColorToken | false; mirror?: boolean; placeholder?: ReactNode; children?: ReactNode; }
export interface DrawingProps { width: number; height: number; viewBox?: string; style?: CSSProperties; children?: ReactNode; }
export type DrawingPaint = ColorToken | "none" | { colors: readonly ColorToken[]; angle?: number; radial?: boolean; };
export interface InkProps { x?: number; y?: number; rotate?: number; opacity?: number; fill?: DrawingPaint; stroke?: DrawingPaint; strokeWidth?: number; shadow?: { color: ColorToken; x?: number; y?: number; blur?: number }; }
export type ShapeProps = InkProps & ( | { kind: "rect"; width: number; height: number; radius?: number } | { kind: "circle"; r: number } | { kind: "ellipse"; rx: number; ry: number } | { kind: "star"; r: number; points?: number; innerR?: number } | { kind: "arc"; r: number; start?: number; sweep: number } | { kind: "polygon" | "polyline"; points: string } | { kind: "path"; d: string } );
export interface ArtTextProps extends InkProps { size?: FontSizeToken | number; weight?: FontWeightToken | number; mono?: boolean; italic?: boolean; spacing?: number; anchor?: "start" | "middle" | "end"; path?: string; children: string | number; }
export interface MotionFrame { x?: number; y?: number; rotate?: number; scale?: number; opacity?: number; }
export interface MotionProps { show?: boolean; trigger?: string | number | boolean; frames?: readonly MotionFrame[]; exit?: MotionFrame; shake?: number; durationMs?: number; delayMs?: number; staggerMs?: number; index?: number; easing?: "out" | "inOut" | "linear" | "spring"; loop?: boolean; children?: ReactNode; }
export interface ParticlesProps { trigger?: number | string | boolean; seed?: number; count?: number; durationMs?: number; /** Origin and attraction target are fractions of the containing box, from top left. */ x?: number; y?: number; /** Clockwise degrees from right; spread is the full cone angle. */ angle?: number; spread?: number; /** Maximum px/s; gravity and attraction strength are px/s². */ speed?: number; gravity?: number; /** Edge restitution 0–1. Omit for free flight. */ bounce?: number; attract?: { x: number; y: number; strength: number }; size?: number; colors?: readonly (ColorToken | `#${string}`)[]; /** Custom polygon: 3–16 local [x,y] points in -1…1. */ shape?: "circle" | "square" | "spark" | readonly (readonly [number, number])[]; /** Number of previous simulation steps to trace (0–12). */ trail?: number; }
```

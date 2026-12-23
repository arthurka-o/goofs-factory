/** Overlay design tokens. Values live in `@goofs/overlay-primitives`; this module owns the shape. */
export interface OverlayColorTokens {
  bg: string;
  bgDeep: string;
  surface: string;
  surfaceAlt: string;
  overlay: string;
  text: string;
  textMuted: string;
  textFaint: string;
  textInverse: string;
  accent: string;
  accentText: string;
  accentHover: string;
  border: string;
  borderMuted: string;
  borderStrong: string;
  focus: string;
  ok: string;
  warn: string;
  danger: string;
  info: string;
  track: string;
}

export interface OverlayFontTokens {
  family: string;
  mono: string;
  size: {
    xs: number;
    sm: number;
    md: number;
    lg: number;
    xl: number;
    xxl: number;
    xxxl: number;
    display: number;
  };
  weight: {
    regular: number;
    medium: number;
    bold: number;
  };
  lineHeight: {
    tight: number;
    normal: number;
    relaxed: number;
  };
}

export interface OverlaySpaceTokens {
  none: number;
  xxs: number;
  xs: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
  xxl: number;
  xxxl: number;
}

export interface OverlayRadiusTokens {
  none: number;
  xs: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
  pill: number;
}

export interface OverlayShadowTokens {
  none: string;
  sm: string;
  lg: string;
}

export interface OverlayMotionTokens {
  instantMs: number;
  fastMs: number;
  standardMs: number;
  slowMs: number;
  easing: string;
}

export interface OverlayZTokens {
  scene: number;
  content: number;
  overlay: number;
  veil: number;
  debug: number;
}

export interface OverlaySafeAreaTokens {
  inset: number;
}

export interface OverlayTokens {
  color: OverlayColorTokens;
  font: OverlayFontTokens;
  space: OverlaySpaceTokens;
  radius: OverlayRadiusTokens;
  shadow: OverlayShadowTokens;
  motion: OverlayMotionTokens;
  z: OverlayZTokens;
  safeArea: OverlaySafeAreaTokens;
}

export type ColorToken = keyof OverlayColorTokens;
export type SpaceToken = keyof OverlaySpaceTokens;
export type RadiusToken = keyof OverlayRadiusTokens;
export type FontSizeToken = keyof OverlayFontTokens["size"];
export type FontWeightToken = keyof OverlayFontTokens["weight"];
export type ShadowToken = keyof OverlayShadowTokens;
export type Tone = "neutral" | "accent" | "ok" | "warn" | "danger";
export type ThemeName = "dark" | "light";
export type Space = SpaceToken | number;
export type Length = number | string;

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/** Theme data pack: every key optional, unknown keys rejected by the caller. */
export type TokenPack = DeepPartial<OverlayTokens>;

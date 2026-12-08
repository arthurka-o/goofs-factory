/** Views reference tokens only through var(); raw pixel values, hex colors, and custom keyframes are rejected at validation. */

export const defaultTheme = {
  // OBS composites the overlay over gameplay, so the stage itself is never painted.
  "color-bg": "transparent",
  "color-surface": "rgba(14, 11, 26, 0.82)",
  "color-surface-raised": "rgba(32, 26, 54, 0.94)",
  "color-border": "rgba(255, 255, 255, 0.14)",
  "color-text": "#f6f3ff",
  "color-text-muted": "rgba(246, 243, 255, 0.72)",
  "color-accent": "#a855f7",
  "color-accent-contrast": "#140a24",
  /** Accent and danger as text, where the saturated fills would be too loud to read. */
  "color-accent-text": "#cda6ff",
  "color-danger-text": "#ff9aa4",
  "color-danger": "#f43f5e",
  "color-success": "#34d399",
  "color-highlight": "#fbbf24",

  "space-1": "4px",
  "space-2": "8px",
  "space-3": "12px",
  "space-4": "20px",
  "space-5": "32px",
  "space-6": "48px",

  "radius-sm": "6px",
  "radius-md": "14px",
  "radius-lg": "24px",
  "radius-full": "9999px",

  "font-family": "'Space Grotesk', ui-sans-serif, system-ui, sans-serif",
  // Broadcast sizes: this type is read from a sofa, not from a desk.
  "font-size-xs": "22px",
  "font-size-sm": "28px",
  "font-size-md": "36px",
  "font-size-lg": "48px",
  "font-size-xl": "64px",
  "font-size-2xl": "96px",
  "font-weight-normal": "500",
  "font-weight-bold": "800",

  "border-width": "2px",
  "shadow-md": "0 8px 24px rgba(0, 0, 0, 0.45)",
  "shadow-lg": "0 18px 48px rgba(0, 0, 0, 0.55)",
  "shadow-glow": "0 0 32px rgba(168, 85, 247, 0.55)",

  "duration-fast": "120ms",
  "duration-base": "240ms",
  "duration-slow": "460ms",
  "ease-standard": "cubic-bezier(0.2, 0, 0, 1)",
  "ease-enter": "cubic-bezier(0.16, 1, 0.3, 1)",
  "ease-exit": "cubic-bezier(0.4, 0, 1, 1)",

  /** Distance every anchor keeps from the canvas edge — the streamer's safe area. */
  "stage-safe-area": "clamp(24px, 4vh, 64px)",
  "avatar-size": "clamp(120px, 22vh, 260px)",
  "board-cell-size": "clamp(56px, 11vh, 140px)",

  "motion-speak-smoothing": "0.7",
  "motion-speak-scale": "0.35",
  "motion-speak-lift": "12px",
  "motion-speak-transition": "60ms",
} as const;

export type ThemeTokenName = keyof typeof defaultTheme;
export type ThemeOverrides = Partial<Record<ThemeTokenName, string>>;

export const CSS_VAR_PREFIX = "--goof-";

const v = (name: ThemeTokenName): string => `var(${CSS_VAR_PREFIX}${name})`;

/**
 * What view code actually writes: `tokens.color.accent`, never `"#a855f7"`. Each of these is
 * a `var()` reference, so the value is resolved by the host at paint time.
 */
export const tokens = {
  color: {
    bg: v("color-bg"),
    surface: v("color-surface"),
    surfaceRaised: v("color-surface-raised"),
    border: v("color-border"),
    text: v("color-text"),
    textMuted: v("color-text-muted"),
    accent: v("color-accent"),
    accentContrast: v("color-accent-contrast"),
    accentText: v("color-accent-text"),
    danger: v("color-danger"),
    dangerText: v("color-danger-text"),
    success: v("color-success"),
    highlight: v("color-highlight"),
  },
  space: {
    1: v("space-1"),
    2: v("space-2"),
    3: v("space-3"),
    4: v("space-4"),
    5: v("space-5"),
    6: v("space-6"),
  },
  radius: {
    sm: v("radius-sm"),
    md: v("radius-md"),
    lg: v("radius-lg"),
    full: v("radius-full"),
  },
  font: {
    family: v("font-family"),
    xs: v("font-size-xs"),
    sm: v("font-size-sm"),
    md: v("font-size-md"),
    lg: v("font-size-lg"),
    xl: v("font-size-xl"),
    "2xl": v("font-size-2xl"),
    normal: v("font-weight-normal"),
    bold: v("font-weight-bold"),
  },
  border: { width: v("border-width") },
  shadow: {
    md: v("shadow-md"),
    lg: v("shadow-lg"),
    glow: v("shadow-glow"),
  },
  duration: {
    fast: v("duration-fast"),
    base: v("duration-base"),
    slow: v("duration-slow"),
  },
  ease: {
    standard: v("ease-standard"),
    enter: v("ease-enter"),
    exit: v("ease-exit"),
  },
  size: {
    safeArea: v("stage-safe-area"),
    avatar: v("avatar-size"),
    boardCell: v("board-cell-size"),
  },
} as const;

export function themeToCssVars(
  overrides: ThemeOverrides = {}
): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...defaultTheme, ...overrides })) {
    vars[`${CSS_VAR_PREFIX}${name}`] = value;
  }
  return vars;
}

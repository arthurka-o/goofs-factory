/**
 * Design tokens.
 *
 * Tokens are **data, not code**. The raw values below are emitted as CSS custom properties
 * on the overlay host root, and everything a view references is a `var()` pointing at one of
 * them. That is what makes restyling every goof a streamer owns a value change on one row
 * rather than a regeneration of every bundle ever produced — and it is why the theme layer
 * has to be addressable from day one even though the streamer-facing theme editor is a much
 * later feature. Retrofitting it would mean reaching back through every goof ever generated.
 *
 * Generated views reference tokens; they never write raw pixel values, hex colors, or their
 * own keyframes. "The model picked 24px this time and 31px next time" is exactly how a
 * design system dies, so this is enforced at validation rather than left to habit.
 */

export const defaultTheme = {
  // OBS composites the overlay over gameplay, so the stage itself is never painted.
  "color-bg": "transparent",
  "color-surface": "rgba(14, 11, 26, 0.82)",
  "color-surface-raised": "rgba(32, 26, 54, 0.94)",
  "color-border": "rgba(255, 255, 255, 0.14)",
  "color-text": "#f6f3ff",
  "color-text-muted": "rgba(246, 243, 255, 0.60)",
  "color-accent": "#a855f7",
  "color-accent-contrast": "#140a24",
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

  "font-family": "'Inter', 'Segoe UI', system-ui, sans-serif",
  "font-size-xs": "14px",
  "font-size-sm": "18px",
  "font-size-md": "24px",
  "font-size-lg": "32px",
  "font-size-xl": "44px",
  "font-size-2xl": "64px",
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
  "stage-safe-area": "48px",
  "avatar-size": "220px",
  "board-cell-size": "132px",

  /**
   * The audio-reactive motion constants, as tokens rather than literals. `SpeakingAvatar`
   * reads them from computed style, so retuning how a speaking avatar moves is a theme
   * change and applies to every TTS-driven goof at once.
   */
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
    danger: v("color-danger"),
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

/**
 * Resolves a theme to the custom properties the host root carries. Overrides are per
 * instance, so two streamers running the same definition can look different without either
 * bundle being touched.
 */
export function themeToCssVars(
  overrides: ThemeOverrides = {}
): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...defaultTheme, ...overrides })) {
    vars[`${CSS_VAR_PREFIX}${name}`] = value;
  }
  return vars;
}

/**
 * Reads a numeric token off an element's computed style. Used for the motion constants,
 * which need to be numbers in JS rather than strings in CSS.
 */
export function readNumericToken(
  element: Element,
  name: ThemeTokenName,
  fallback: number
): number {
  const raw = getComputedStyle(element)
    .getPropertyValue(`${CSS_VAR_PREFIX}${name}`)
    .trim();
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

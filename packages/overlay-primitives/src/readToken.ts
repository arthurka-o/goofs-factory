import { CSS_VAR_PREFIX, type ThemeTokenName } from "./tokens";

/**
 * Reads a numeric token off an element's computed style, for the motion constants that need
 * to be numbers in JS rather than strings in CSS.
 *
 * Kept out of `tokens.ts` deliberately: that module is imported by the Node runtime and by
 * server components, and must stay free of DOM globals. Token *values* are data; reading
 * them off a live element is a browser concern.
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

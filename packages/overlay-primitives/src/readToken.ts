import { CSS_VAR_PREFIX, type ThemeTokenName } from "./tokens";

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

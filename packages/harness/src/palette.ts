/**
 * The icon palette, read from the app's own CSS: `--brand-*` in `globals.css` is the one place a
 * brand colour is written, and every mark is drawn from it.
 */
import { readFileSync } from "node:fs";

/** What an icon may draw with, by role. */
export interface IconPalette {
  /** The main glyph. */
  green: string;
  /** The two corner badges. */
  accent: string;
  /** Every glyph's outline. */
  ink: string;
}

/** The CSS custom property behind each role. */
const TOKENS: [keyof IconPalette, string][] = [
  ["green", "brand-green"],
  ["accent", "brand-accent"],
  ["ink", "brand-ink"],
];

/** `#abc` and `#aabbcc` as one string, so a stored palette does not depend on how it was written. */
function hex(value: string): string | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (match === null) return null;
  const digits = match[1].toLowerCase();
  return `#${digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits}`;
}

/** Reads the palette out of the app's stylesheet, naming every token it could not find. */
export function parseBrandPalette(css: string): IconPalette {
  const palette = {} as IconPalette;
  const missing: string[] = [];

  for (const [role, token] of TOKENS) {
    // The first declaration wins: the dark theme's `:root` carries the brand, and the light theme
    // re-points the accent at a darker green rather than restating the palette.
    const match = new RegExp(`--${token}\\s*:\\s*(#[0-9a-fA-F]{3,8})`).exec(css);
    const colour = match === null ? null : hex(match[1]);
    if (colour === null) missing.push(`--${token}`);
    else palette[role] = colour;
  }

  if (missing.length > 0) {
    throw new Error(`The brand palette is missing ${missing.join(", ")} — add them to :root in globals.css`);
  }
  return palette;
}

/** The palette as the stylesheet on disk has it. */
export function readBrandPalette(cssPath: string): IconPalette {
  return parseBrandPalette(readFileSync(cssPath, "utf8"));
}

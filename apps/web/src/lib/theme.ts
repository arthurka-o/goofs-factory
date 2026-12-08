/**
 * The panel's theme. The stored preference is `system` or an explicit choice; the resolved theme
 * is what the CSS keys off. Client-only: it reads localStorage and matchMedia.
 */

export type ThemePref = "dark" | "light" | "system";
export type Theme = "dark" | "light";

const STORAGE_KEY = "goofs.theme";

/** Fired on `window` when the resolved theme changes, so open panels can restyle themselves. */
export const THEME_CHANGE = "goofs:themechange";

export const THEME_PREFS: ThemePref[] = ["dark", "light", "system"];

export function readPref(): ThemePref {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === "light" || raw === "system" ? raw : "dark";
  } catch {
    return "dark";
  }
}

export function writePref(pref: ThemePref): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* localStorage blocked: the theme still applies to this page view */
  }
}

/** `system` follows the OS; the others are what the user asked for. */
export function resolve(pref: ThemePref): Theme {
  if (pref === "system") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return pref;
}

/** Paints the theme onto `<html>` and tells anything already on screen. */
export function applyPref(pref: ThemePref): Theme {
  const theme = resolve(pref);
  const root = document.documentElement;
  if (root.dataset.theme !== theme) {
    root.dataset.theme = theme;
    window.dispatchEvent(new Event(THEME_CHANGE));
  }
  return theme;
}

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

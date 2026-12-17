import type { CSSProperties } from "react";
import type {
  ColorToken,
  FontSizeToken,
  FontWeightToken,
  RadiusToken,
  ShadowToken,
  Space,
  Tone,
} from "@goofs/goof-sdk/tokens";
import { CSS_VAR_PREFIX, kebabCase } from "./tokens.js";

export function spaceVar(space: Space): string {
  if (typeof space === "number") return space + "px";
  return "var(" + CSS_VAR_PREFIX + "-space-" + kebabCase(space) + ")";
}

export function radiusVar(radius: RadiusToken): string {
  return "var(" + CSS_VAR_PREFIX + "-radius-" + kebabCase(radius) + ")";
}

export function fontSizeVar(size: FontSizeToken): string {
  return "var(" + CSS_VAR_PREFIX + "-font-size-" + kebabCase(size) + ")";
}

export function fontWeightVar(weight: FontWeightToken): string {
  return "var(" + CSS_VAR_PREFIX + "-font-weight-" + kebabCase(weight) + ")";
}

export function shadowVar(shadow: ShadowToken): string {
  return "var(" + CSS_VAR_PREFIX + "-shadow-" + kebabCase(shadow) + ")";
}

const TONE_COLOR: Record<Tone, ColorToken> = {
  neutral: "textMuted",
  accent: "accent",
  ok: "ok",
  warn: "warn",
  danger: "danger",
};

export function toneColor(tone: Tone): ColorToken {
  return TONE_COLOR[tone];
}

export function toneVar(tone: Tone): string {
  return "var(" + CSS_VAR_PREFIX + "-color-" + kebabCase(TONE_COLOR[tone]) + ")";
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Deterministic random source. The overlay never uses Math.random. */
export function seededRandom(seed: number): () => number {
  let state = (Math.trunc(seed) >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function formatClock(totalMs: number): string {
  const ms = Math.max(0, Math.trunc(totalMs));
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return minutes + ":" + String(seconds).padStart(2, "0");
}

export function formatSeconds(totalMs: number): string {
  return String(Math.max(0, Math.ceil(totalMs / 1000)));
}

/** Builds a style object that carries CSS custom properties. */
export function styleVars(vars: Record<string, string | number | undefined>): CSSProperties {
  const style: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) continue;
    style[key] = value;
  }
  return style as CSSProperties;
}

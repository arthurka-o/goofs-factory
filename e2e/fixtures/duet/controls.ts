import type { ControlDescriptor } from "@goofs/goof-sdk";

export const SPEAK_ALPHA = "speakAlpha";
export const SPEAK_BOTH = "speakBoth";

/**
 * Two presses rather than one, because "both speakers move" on its own is not evidence of
 * anything: a single shared amplitude fanned out to every subscriber would pass it. Voicing
 * one speaker alone is what makes the other one's stillness an assertion.
 */
export const controls: ControlDescriptor[] = [
  { id: SPEAK_ALPHA, kind: "button", label: "Alpha speaks" },
  { id: SPEAK_BOTH, kind: "button", label: "Both speak" },
];

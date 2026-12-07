import type { ControlDescriptor } from "@goofs/goof-sdk";

export const SPEAK_ALPHA = "speakAlpha";
export const SPEAK_BOTH = "speakBoth";

/** A single shared amplitude fanned out to every subscriber also moves both speakers, so "both moved" proves nothing; assert one speaker's silence. */
export const controls: ControlDescriptor[] = [
  { id: SPEAK_ALPHA, kind: "button", label: "Alpha speaks" },
  { id: SPEAK_BOTH, kind: "button", label: "Both speak" },
];

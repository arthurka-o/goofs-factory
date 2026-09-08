import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * Two controls the streamer sets from the panel; `logic.ts` reads both on every viewer poll
 * and whenever either one changes, so dragging the threshold mid-stream re-evaluates the
 * curtain without a restart.
 *
 * `threshold` is the number the curtain reacts to; `direction` is which side of it drops the
 * curtain — `above` for "only N people can watch this" (curtain falls when the room gets too
 * big), `below` for the inverse.
 */
export const THRESHOLD_CONTROL = "threshold";
export const DIRECTION_CONTROL = "direction";

export const controls: ControlDescriptor[] = [
  {
    id: THRESHOLD_CONTROL,
    kind: "number",
    label: "Viewer threshold",
    min: 0,
    step: 100,
    defaultValue: 8000,
  },
  {
    id: DIRECTION_CONTROL,
    kind: "select",
    label: "Curtain falls when the count is",
    options: [
      { value: "above", label: "above the threshold" },
      { value: "below", label: "below the threshold" },
    ],
    defaultValue: "above",
  },
];

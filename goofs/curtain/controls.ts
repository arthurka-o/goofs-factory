import type { ControlDescriptor } from "@goofs/goof-sdk";

/** `above` drops the curtain when the viewer count is over the threshold; `below` drops it when the count is under it. */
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

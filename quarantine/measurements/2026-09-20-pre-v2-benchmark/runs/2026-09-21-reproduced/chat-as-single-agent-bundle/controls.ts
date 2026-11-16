import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * The batch size is a config knob the streamer can drag live — useful for rehearsal (set it
 * to 2 to test without spamming chat) and for shortening the cadence on a slow night. Every
 * change restarts the count against the new threshold; the history of past picks is
 * untouched, because the threshold didn't change the picks that already happened.
 *
 * `clear` is the reset the platform derives — wiping `count`, `currentPick` and `picks`
 * back to their declared defaults.
 *
 * No voice control: TTS voices are bound once per instance on the platform side, and a
 * control panel voice picker would be publishing a vendor's vocabulary.
 */
export const controls: ControlDescriptor[] = [
  {
    id: "batchSize",
    kind: "number",
    label: "Messages per pick",
    default: 10,
    min: 1,
    max: 100,
    step: 1,
    group: "Cadence",
  },
  { id: "clear", kind: "button", label: "Reset lottery", variant: "danger" },
];
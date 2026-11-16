import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * The two buttons the approved sentences named: an add button for the streamer's tap
 * and a reset button for getting the overlay back to zero. `reset` is grouped because
 * it operates the goof rather than configuring it — the panel puts it on the desk
 * next to `addDeath` rather than in the config rail.
 *
 * No chat command, no image, no valued control. The streamer's spec was the whole
 * of what this goof is, and the implementation is no larger than it.
 */
export const controls: ControlDescriptor[] = [
  { id: "addDeath", kind: "button", label: "Add death" },
  {
    id: "reset",
    kind: "button",
    label: "Reset counter",
    group: "Counter",
    variant: "danger",
  },
];
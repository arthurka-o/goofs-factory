import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * Only one control, and it is a streamer-facing one rather than a configuration value.
 * No configuration: there is no interval to set (it is ten, and that is part of what
 * this goof *is*), no voice to pick (the platform owns that), no content to author.
 */
export const controls: ControlDescriptor[] = [
  {
    id: "reset",
    kind: "button",
    label: "Reset picks and counter",
    group: "Desk",
    variant: "danger",
  },
];
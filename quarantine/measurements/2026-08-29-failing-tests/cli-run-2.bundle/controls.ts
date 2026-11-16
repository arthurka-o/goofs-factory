import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * One operating control: reset both counts. The labels for the bars live in the view,
 * because the options are fixed by the chat command (!a / !b) and not streamer content.
 */
export const controls: ControlDescriptor[] = [
  {
    id: "reset",
    kind: "button",
    label: "Reset votes",
    variant: "danger",
    group: "Voting",
  },
];
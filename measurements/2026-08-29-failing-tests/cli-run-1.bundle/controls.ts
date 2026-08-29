import type { ControlDescriptor } from "@goofs/goof-sdk";

export const controls: ControlDescriptor[] = [
  {
    id: "reset",
    kind: "button",
    label: "Reset votes",
    variant: "danger",
    group: "Voting",
  },
];
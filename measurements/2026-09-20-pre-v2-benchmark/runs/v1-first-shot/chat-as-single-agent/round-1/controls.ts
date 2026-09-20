import type { ControlDescriptor } from "@goofs/goof-sdk";

export const controls: ControlDescriptor[] = [
  {
    id: "messageCount",
    kind: "number",
    label: "Messages since last play",
    group: "Counter",
  },
  {
    id: "clearCount",
    kind: "button",
    label: "Reset counter",
    group: "Counter",
  },
];
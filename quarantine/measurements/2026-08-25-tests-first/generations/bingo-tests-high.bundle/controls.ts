import type { ControlDescriptor } from "@goofs/goof-sdk";

export const controls: ControlDescriptor[] = [
  {
    id: "squares",
    kind: "text",
    label: "Board squares",
    placeholder: "One square per line",
    multiline: true,
    defaultValue: "",
  },
];
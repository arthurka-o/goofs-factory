import type { ControlDef } from "@goofs/goof-sdk";

export const controls = [
  { id: "slices", label: "Wheel slices", group: "ready.setting", kind: "collection",
    min: 2, max: 8, default: ["Encore", "Speed round", "Wild card", "Double points"] },
  { id: "spin", kind: "button", label: "Spin wheel" },
] satisfies ControlDef[];

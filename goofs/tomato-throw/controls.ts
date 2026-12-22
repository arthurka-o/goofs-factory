import type { ActionDefinition } from "@goofs/goof-sdk";

export const count = { id: "count", label: "Tomatoes", min: 1, max: 3, default: 1 } as const;
export const chat = {
  id: "chat",
  command: "!tomato",
  editable: true,
  cooldown: 5,
  globalCooldown: 0,
  audience: "Everyone",
} as const;
export const cheer = { id: "cheer", cheer: 100, enabled: false } as const;
export const reward = { id: "points", reward: "Tomato Barrage", editable: true, values: { count: 3 } } as const;

export const actions = [{
  id: "throw",
  label: "Throw tomatoes",
  parameters: [count],
  bindings: [chat, cheer, reward],
}] as const satisfies readonly ActionDefinition[];

export const controls = [
  { id: "tomato", label: "Tomato", kind: "select", group: "ready.image", options: ["red", "green"], default: "red" },
  { id: "sound", label: "Impact sound", kind: "select", group: "ready.audio", options: ["splat", "squeak", "squish", "drippy", "cartoon"], default: "splat" },
  { id: "throw", label: "Throw tomato", kind: "button" },
  { id: "clear", label: "Clear splat", kind: "button" },
];

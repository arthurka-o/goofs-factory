import type { ActionDefinition } from "@goofs/goof-sdk";

export const count = { id: "count", label: "Tomatoes", min: 1, max: 3, default: 1 } as const;
export const chat = { id: "chat", command: "!tomato" } as const;
export const reward = { id: "points", reward: "Tomato Barrage", values: { count: 3 } } as const;

export const actions = [{
  id: "throw",
  label: "Throw tomatoes",
  parameters: [count],
  bindings: [chat, reward],
}] as const satisfies readonly ActionDefinition[];

export const controls = [
  { id: "tomato", label: "Tomato", kind: "select", group: "ready.image", options: ["red", "green"], default: "red" },
  { id: "sound", label: "Impact sound", kind: "select", group: "ready.audio", options: ["splat", "squeak"], default: "splat" },
  { id: "cooldown", label: "Cooldown (seconds)", kind: "slider", group: "ready.setting", min: 0, max: 60, step: 1, default: 5 },
  { id: "throw", label: "Throw tomato", kind: "button" },
  { id: "clear", label: "Clear splat", kind: "button" },
];

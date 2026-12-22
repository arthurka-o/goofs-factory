export const controls = [
  { id: "tomato", label: "Tomato", kind: "select", group: "ready.image", options: ["red", "green"], default: "red" },
  { id: "sound", label: "Impact sound", kind: "select", group: "ready.audio", options: ["splat", "squeak"], default: "splat" },
  { id: "cooldown", label: "Cooldown (seconds)", kind: "slider", group: "ready.setting", min: 0, max: 60, step: 1, default: 5 },
  { id: "throw", label: "Throw tomato", kind: "button" },
  { id: "clear", label: "Clear splat", kind: "button" },
];

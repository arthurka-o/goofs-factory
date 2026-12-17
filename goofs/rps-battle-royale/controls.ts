export const controls = [
  { id: "start", label: "Start round", kind: "button" },
  { id: "pause", label: "Pause", kind: "button" },
  { id: "reset", label: "Reset match", kind: "button" },
  { id: "resume", label: "Resume from state", kind: "button" },
  { id: "slower", label: "Slower", kind: "button" },
  { id: "faster", label: "Faster", kind: "button" },
  { id: "speed", label: "Simulation speed", kind: "slider", min: 1, max: 5, step: 1, default: 2 },
  { id: "joining", label: "Accept joins", kind: "toggle", action: "action.joining", default: true },
];

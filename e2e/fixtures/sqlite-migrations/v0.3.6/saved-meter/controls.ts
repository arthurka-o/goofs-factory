export const controls = [
  { id: "reset", label: "Reset the meter", kind: "button" },
  { id: "threshold", label: "Alert threshold", kind: "slider", min: 5, max: 100, step: 5, default: 60 },
  { id: "threshold_up", label: "Raise the threshold", kind: "button" },
  { id: "threshold_down", label: "Lower the threshold", kind: "button" },
];

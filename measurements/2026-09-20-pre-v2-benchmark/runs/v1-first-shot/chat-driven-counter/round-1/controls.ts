import type { ControlDescriptor } from "@goofs/goof-sdk";

/**
 * One button: increments the death count by one. There is deliberately no reset here —
 * "survives stream restarts" is part of what this goof is, and a stray click would erase a
 * number the streamer has been earning on stream.
 */
export const controls: ControlDescriptor[] = [
  { id: "addDeath", kind: "button", label: "+1 death" },
];
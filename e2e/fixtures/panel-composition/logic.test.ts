export const scenarios = [{
  id: "pick", description: "Pick a player by ID", seed: 1,
  steps: [{ atMs: 0, event: { type: "control", id: "pick", value: "b2" }, expect: [{ path: "winner", equals: "b2" }] }],
}];

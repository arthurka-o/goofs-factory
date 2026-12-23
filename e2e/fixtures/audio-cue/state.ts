export type State = { count: number };

export const stateContract = {
  id: "audio-cue",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["count"],
    properties: {
      count: { type: "integer", minimum: 0, maximum: 1000 },
    },
  },
};

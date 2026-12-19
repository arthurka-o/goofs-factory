export type State = { phase: string; seq: number };

export const stateContract = {
  id: "audio-matrix",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["phase", "seq"],
    properties: {
      phase: { type: "string", maxLength: 32 },
      seq: { type: "integer", minimum: 0, maximum: 1000 },
    },
  },
};

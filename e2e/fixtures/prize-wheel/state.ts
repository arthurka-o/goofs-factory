export type State = { winner: string; slices: string[] };

export const stateContract = {
  id: "prize-wheel",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["winner", "slices"],
    properties: {
      winner: { type: "string", maxLength: 128 },
      slices: { type: "array", items: { type: "string", maxLength: 128 } },
    },
  },
};

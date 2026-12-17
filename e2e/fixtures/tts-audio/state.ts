export type State = { spoken: boolean; error: string };

export const stateContract = {
  id: "tts-audio",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["spoken", "error"],
    properties: {
      spoken: { type: "boolean" },
      error: { type: "string", maxLength: 200 },
    },
  },
};

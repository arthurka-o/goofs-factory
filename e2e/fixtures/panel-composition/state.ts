export type State = {
  players: { id: string; name: string; score: number; locked: boolean }[];
  winner: string;
  picked: boolean;
  clip: string;
  bingo_free: boolean;
  bingo_chat: boolean;
};

export const stateContract = {
  id: "panel-composition",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["players", "winner", "picked", "clip", "bingo_free", "bingo_chat"],
    properties: {
      players: { type: "array", items: {
        type: "object", additionalProperties: false, required: ["id", "name", "score", "locked"],
        properties: {
          id: { type: "string", maxLength: 32 }, name: { type: "string", maxLength: 32 },
          score: { type: "integer", minimum: 0, maximum: 100 }, locked: { type: "boolean" },
        },
      } },
      winner: { type: "string", maxLength: 32 }, picked: { type: "boolean" },
      clip: { type: "string", maxLength: 32 }, bingo_free: { type: "boolean" }, bingo_chat: { type: "boolean" },
    },
  },
};

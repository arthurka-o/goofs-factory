export type State = {
  chatCount: number;
  lastChat: string;
  llmStarted: boolean;
  llmDone: boolean;
  llmReply: string;
  error: string;
};

export const stateContract = {
  id: "slow-effect",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["chatCount", "lastChat", "llmStarted", "llmDone", "llmReply", "error"],
    properties: {
      chatCount: { type: "integer", minimum: 0, maximum: 100000 },
      lastChat: { type: "string", maxLength: 200 },
      llmStarted: { type: "boolean" },
      llmDone: { type: "boolean" },
      llmReply: { type: "string", maxLength: 200 },
      error: { type: "string", maxLength: 200 },
    },
  },
};

export function hydrate(raw: Partial<State>): State {
  return {
    chatCount: raw.chatCount ?? 0,
    lastChat: raw.lastChat ?? "",
    llmStarted: raw.llmStarted ?? false,
    llmDone: raw.llmDone ?? false,
    llmReply: raw.llmReply ?? "",
    error: raw.error ?? "",
  };
}

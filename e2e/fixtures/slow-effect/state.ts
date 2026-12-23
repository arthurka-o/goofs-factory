export type State = {
  chatCount: number;
  lastChat: string;
  lastChatAt: number;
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
    required: ["chatCount", "lastChat", "lastChatAt", "llmStarted", "llmDone", "llmReply", "error"],
    properties: {
      chatCount: { type: "integer", minimum: 0, maximum: 100000 },
      lastChat: { type: "string", maxLength: 200 },
      lastChatAt: { type: "number", minimum: 0 },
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
    lastChatAt: raw.lastChatAt ?? 0,
    llmStarted: raw.llmStarted ?? false,
    llmDone: raw.llmDone ?? false,
    llmReply: raw.llmReply ?? "",
    error: raw.error ?? "",
  };
}

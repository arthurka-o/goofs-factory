export type State = {
  chats: number;
  matched: number;
  attempts: number;
  ok: boolean;
  result: string;
  error: string;
  delayed: number;
  delayedFired: number;
  delayedAttempts: number;
  delayedOk: boolean;
  delayedResult: string;
  delayedError: string;
};

export const stateContract = {
  id: "obs-stream-stop",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["chats", "matched", "attempts", "ok", "result", "error", "delayed", "delayedFired", "delayedAttempts", "delayedOk", "delayedResult", "delayedError"],
    properties: {
      chats: { type: "integer", minimum: 0, maximum: 100000 },
      matched: { type: "integer", minimum: 0, maximum: 100000 },
      attempts: { type: "integer", minimum: 0, maximum: 100000 },
      ok: { type: "boolean" },
      result: { type: "string", maxLength: 200 },
      error: { type: "string", maxLength: 200 },
      delayed: { type: "integer", minimum: 0, maximum: 100000 },
      delayedFired: { type: "integer", minimum: 0, maximum: 100000 },
      delayedAttempts: { type: "integer", minimum: 0, maximum: 100000 },
      delayedOk: { type: "boolean" },
      delayedResult: { type: "string", maxLength: 200 },
      delayedError: { type: "string", maxLength: 200 },
    },
  },
};

export function hydrate(raw: Partial<State>): State {
  return {
    chats: raw.chats ?? 0,
    matched: raw.matched ?? 0,
    attempts: raw.attempts ?? 0,
    ok: raw.ok ?? false,
    result: raw.result ?? "",
    error: raw.error ?? "",
    delayed: raw.delayed ?? 0,
    delayedFired: raw.delayedFired ?? 0,
    delayedAttempts: raw.delayedAttempts ?? 0,
    delayedOk: raw.delayedOk ?? false,
    delayedResult: raw.delayedResult ?? "",
    delayedError: raw.delayedError ?? "",
  };
}

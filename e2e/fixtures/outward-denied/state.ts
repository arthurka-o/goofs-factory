export type State = {
  mode: string;
  denied: boolean;
  error: string;
};

export const stateContract = {
  id: "outward-denied",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["mode", "denied", "error"],
    properties: {
      mode: { type: "string", maxLength: 64 },
      denied: { type: "boolean" },
      error: { type: "string", maxLength: 200 },
    },
  },
};

export function hydrate(raw: Partial<State>): State {
  return {
    mode: raw.mode ?? "idle",
    denied: raw.denied ?? false,
    error: raw.error ?? "",
  };
}

export type State = {
  mode: string;
  denied: boolean;
  error: string;
  observed: string;
  result: string;
};

export const stateContract = {
  id: "outward-denied",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["mode", "denied", "error", "observed", "result"],
    properties: {
      mode: { type: "string", maxLength: 64 },
      denied: { type: "boolean" },
      error: { type: "string", maxLength: 200 },
      observed: { type: "string", maxLength: 128 },
      result: { type: "string", maxLength: 2000 },
    },
  },
};

export function hydrate(raw: Partial<State>): State {
  return {
    mode: raw.mode ?? "idle",
    denied: raw.denied ?? false,
    error: raw.error ?? "",
    observed: raw.observed ?? "",
    result: raw.result ?? "",
  };
}

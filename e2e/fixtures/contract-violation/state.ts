export type State = {
  count: number | string;
  gate: boolean;
};

export const stateContract = {
  id: "contract-violation",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["count", "gate"],
    properties: {
      count: { type: "integer", minimum: 0, maximum: 1000 },
      gate: { type: "boolean" },
    },
  },
};

export function hydrate(raw: Partial<State>): State {
  return {
    count: raw.count ?? 0,
    gate: raw.gate ?? false,
  };
}

export type ChaosEntry = {
  id: string;
  author: string;
  body: string;
  delta: number;
  atMs: number;
  highlight: boolean;
};

export type State = {
  meter: number;
  threshold: number;
  peak: number;
  alerts: number;
  total: number;
  commands: number;
  trend: number[];
  history: ChaosEntry[];
  last: string;
};

export const METER_MAX = 100;
export const TREND_LIMIT = 30;
export const HISTORY_LIMIT = 12;
export const HIGHLIGHT_DELTA = 5;

const entry = {
  type: "object",
  additionalProperties: false,
  required: ["id", "author", "body", "delta", "atMs", "highlight"],
  properties: {
    id: { type: "string", maxLength: 64 },
    author: { type: "string", maxLength: 64 },
    body: { type: "string", maxLength: 200 },
    delta: { type: "integer", minimum: -100, maximum: 100 },
    atMs: { type: "integer", minimum: 0, maximum: 4102444800000 },
    highlight: { type: "boolean" },
  },
};

export const stateContract = {
  id: "chat-chaos-meter",
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "meter",
      "threshold",
      "peak",
      "alerts",
      "total",
      "commands",
      "trend",
      "history",
      "last",
    ],
    properties: {
      meter: { type: "number", minimum: 0, maximum: 100 },
      threshold: { type: "number", minimum: 5, maximum: 100 },
      peak: { type: "number", minimum: 0, maximum: 100 },
      alerts: { type: "integer", minimum: 0, maximum: 9999 },
      total: { type: "integer", minimum: 0, maximum: 999999 },
      commands: { type: "integer", minimum: 0, maximum: 999999 },
      trend: { type: "array", items: { type: "number", minimum: 0, maximum: 100 } },
      history: { type: "array", items: entry },
      last: { type: "string", maxLength: 200 },
    },
  },
};

/** Rebuilds the meter from the durable projection. */
export function hydrate(raw: Partial<State>): State {
  return {
    meter: raw.meter ?? 0,
    threshold: raw.threshold ?? 60,
    peak: raw.peak ?? 0,
    alerts: raw.alerts ?? 0,
    total: raw.total ?? 0,
    commands: raw.commands ?? 0,
    trend: raw.trend ?? [],
    history: raw.history ?? [],
    last: raw.last ?? "",
  };
}

export type GoalEventKind =
  | "subscription"
  | "resubscription"
  | "gift"
  | "cheer"
  | "follow"
  | "raid";

export type GoalEvent = {
  id: string;
  kind: GoalEventKind;
  user: string;
  amount: number;
  points: number;
  atMs: number;
};

export type State = {
  goal: number;
  progress: number;
  percent: number;
  milestones: number;
  celebration: number;
  total: number;
  supporters: string[];
  events: GoalEvent[];
  seen: string[];
  last: string;
};

export const EVENT_LIMIT = 12;
export const SUPPORTER_LIMIT = 32;
export const SEEN_LIMIT = 64;

const goalEvent = {
  type: "object",
  additionalProperties: false,
  required: ["id", "kind", "user", "amount", "points", "atMs"],
  properties: {
    id: { type: "string", maxLength: 64 },
    kind: { type: "string", enum: ["subscription", "resubscription", "gift", "cheer", "follow", "raid"] },
    user: { type: "string", maxLength: 64 },
    amount: { type: "integer", minimum: 0, maximum: 1000000 },
    points: { type: "integer", minimum: 0, maximum: 100000 },
    atMs: { type: "integer", minimum: 0, maximum: 4102444800000 },
  },
};

export const stateContract = {
  id: "sub-goal-tracker",
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "goal",
      "progress",
      "percent",
      "milestones",
      "celebration",
      "total",
      "supporters",
      "events",
      "seen",
      "last",
    ],
    properties: {
      goal: { type: "integer", minimum: 1, maximum: 1000 },
      progress: { type: "integer", minimum: 0, maximum: 1000 },
      percent: { type: "integer", minimum: 0, maximum: 100 },
      milestones: { type: "integer", minimum: 0, maximum: 9999 },
      celebration: { type: "integer", minimum: 0, maximum: 9999 },
      total: { type: "integer", minimum: 0, maximum: 999999 },
      supporters: { type: "array", items: { type: "string", maxLength: 64 } },
      events: { type: "array", items: goalEvent },
      seen: { type: "array", items: { type: "string", maxLength: 64 } },
      last: { type: "string", maxLength: 200 },
    },
  },
};

/** Rebuilds the tracker from the durable projection. */
export function hydrate(raw: Partial<State>): State {
  return {
    goal: raw.goal ?? 10,
    progress: raw.progress ?? 0,
    percent: raw.percent ?? 0,
    milestones: raw.milestones ?? 0,
    celebration: raw.celebration ?? 0,
    total: raw.total ?? 0,
    supporters: raw.supporters ?? [],
    events: raw.events ?? [],
    seen: raw.seen ?? [],
    last: raw.last ?? "",
  };
}

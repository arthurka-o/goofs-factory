export type ThrowSource = "chat" | "reward" | "manual";

export type ThrowRecord = {
  id: string;
  author: string;
  source: ThrowSource;
  count: number;
  atMs: number;
};

export type CooldownRecord = {
  viewer: string;
  lastMs: number;
};

export type State = {
  hits: number;
  splats: number;
  throws: number;
  blocked: number;
  rewards: number;
  cleared: boolean;
  seq: number;
  tomato: string;
  sound: string;
  cooldown: number;
  lastAuthor: string;
  lastSource: string;
  lastCount: number;
  lastAtMs: number;
  recent: ThrowRecord[];
  cooldowns: CooldownRecord[];
};

export const DEFAULT_TOMATO = "red";
export const TOMATO_CHOICES = ["red", "green"] as const;
export const DEFAULT_SOUND = "splat";
export const SOUND_CHOICES = ["splat", "squeak"] as const;
export const DEFAULT_COOLDOWN = 5;
export const MIN_COOLDOWN = 0;
export const MAX_COOLDOWN = 60;
export const REWARD_COST = 250;
export const RECENT_LIMIT = 12;
export const COOLDOWN_VIEWERS = 64;
export const MAX_TIME = 4102444800000;
export const MAX_HITS = 999999;
export const MAX_REWARDS = 99999;
export const MAX_SEQ = 1000000;

const recentEntry = {
  type: "object",
  additionalProperties: false,
  required: ["id", "author", "source", "count", "atMs"],
  properties: {
    id: { type: "string", maxLength: 64 },
    author: { type: "string", maxLength: 64 },
    source: { type: "string", enum: ["chat", "reward", "manual"] },
    count: { type: "integer", minimum: 1, maximum: 99 },
    atMs: { type: "integer", minimum: 0, maximum: MAX_TIME },
  },
};

const cooldownEntry = {
  type: "object",
  additionalProperties: false,
  required: ["viewer", "lastMs"],
  properties: {
    viewer: { type: "string", maxLength: 64 },
    lastMs: { type: "integer", minimum: 0, maximum: MAX_TIME },
  },
};

export const stateContract = {
  id: "tomato-throw",
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "hits",
      "splats",
      "throws",
      "blocked",
      "rewards",
      "cleared",
      "seq",
      "tomato",
      "sound",
      "cooldown",
      "lastAuthor",
      "lastSource",
      "lastCount",
      "lastAtMs",
      "recent",
      "cooldowns",
    ],
    properties: {
      splats: { type: "integer", minimum: 0, maximum: MAX_HITS },
      hits: { type: "integer", minimum: 0, maximum: MAX_HITS },
      throws: { type: "integer", minimum: 0, maximum: MAX_HITS },
      blocked: { type: "integer", minimum: 0, maximum: MAX_HITS },
      rewards: { type: "integer", minimum: 0, maximum: MAX_REWARDS },
      cleared: { type: "boolean" },
      seq: { type: "integer", minimum: 0, maximum: MAX_SEQ },
      tomato: { type: "string", maxLength: 64 },
      sound: { type: "string", maxLength: 32 },
      cooldown: { type: "integer", minimum: MIN_COOLDOWN, maximum: MAX_COOLDOWN },
      lastAuthor: { type: "string", maxLength: 64 },
      lastSource: { type: "string", enum: ["", "chat", "reward", "manual"] },
      lastCount: { type: "integer", minimum: 0, maximum: 99 },
      lastAtMs: { type: "integer", minimum: 0, maximum: MAX_TIME },
      recent: { type: "array", items: recentEntry },
      cooldowns: { type: "array", items: cooldownEntry },
    },
  },
};

/** Rebuilds the overlay from the durable projection. */
export function hydrate(raw: Partial<State>): State {
  return {
    hits: raw.hits ?? 0,
    splats: raw.splats ?? 0,
    throws: raw.throws ?? 0,
    blocked: raw.blocked ?? 0,
    rewards: raw.rewards ?? 0,
    cleared: raw.cleared ?? false,
    seq: raw.seq ?? 0,
    tomato: raw.tomato ?? DEFAULT_TOMATO,
    sound: raw.sound ?? DEFAULT_SOUND,
    cooldown: raw.cooldown ?? DEFAULT_COOLDOWN,
    lastAuthor: raw.lastAuthor ?? "",
    lastSource: raw.lastSource ?? "",
    lastCount: raw.lastCount ?? 0,
    lastAtMs: raw.lastAtMs ?? 0,
    recent: raw.recent ?? [],
    cooldowns: raw.cooldowns ?? [],
  };
}

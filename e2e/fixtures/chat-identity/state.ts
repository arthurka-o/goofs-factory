export type ChatIdentity = {
  id: string;
  author: string;
  authorId: string;
  role: string;
  subscriber: boolean;
  tier: number;
  badges: string[];
  body: string;
  atMs: number;
};

export type State = {
  chats: number;
  returning: number;
  lastId: string;
  lastAuthor: string;
  lastAuthorId: string;
  lastRole: string;
  lastSubscriber: boolean;
  lastTier: number;
  lastTierKnown: boolean;
  lastBadges: string[];
  lastBody: string;
  recent: ChatIdentity[];
  roles: string[];
  tiers: number[];
  seenIds: string[];
};

export const RECENT_LIMIT = 8;
export const ROLE_LIMIT = 16;
export const TIER_LIMIT = 16;
export const SEEN_LIMIT = 64;

const identityRecord = {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "author",
    "authorId",
    "role",
    "subscriber",
    "tier",
    "badges",
    "body",
    "atMs",
  ],
  properties: {
    id: { type: "string", maxLength: 64 },
    author: { type: "string", maxLength: 64 },
    authorId: { type: "string", maxLength: 64 },
    role: { type: "string", maxLength: 16 },
    subscriber: { type: "boolean" },
    tier: { type: "integer", minimum: 0, maximum: 3 },
    badges: {
      type: "array",
      items: { type: "string", maxLength: 32 },
    },
    body: { type: "string", maxLength: 200 },
    atMs: { type: "integer", minimum: 0, maximum: 4102444800000 },
  },
};

export const stateContract = {
  id: "chat-identity",
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "chats",
      "returning",
      "lastId",
      "lastAuthor",
      "lastAuthorId",
      "lastRole",
      "lastSubscriber",
      "lastTier",
      "lastTierKnown",
      "lastBadges",
      "lastBody",
      "recent",
      "roles",
      "tiers",
      "seenIds",
    ],
    properties: {
      chats: { type: "integer", minimum: 0, maximum: 999999 },
      returning: { type: "integer", minimum: 0, maximum: 999999 },
      lastId: { type: "string", maxLength: 64 },
      lastAuthor: { type: "string", maxLength: 64 },
      lastAuthorId: { type: "string", maxLength: 64 },
      lastRole: { type: "string", maxLength: 16 },
      lastSubscriber: { type: "boolean" },
      lastTier: { type: "integer", minimum: 0, maximum: 3 },
      lastTierKnown: { type: "boolean" },
      lastBadges: {
        type: "array",
        items: { type: "string", maxLength: 32 },
      },
      lastBody: { type: "string", maxLength: 200 },
      recent: {
        type: "array",
        items: identityRecord,
      },
      roles: {
        type: "array",
        items: { type: "string", maxLength: 16 },
      },
      tiers: {
        type: "array",
        items: { type: "integer", minimum: 0, maximum: 3 },
      },
      seenIds: {
        type: "array",
        items: { type: "string", maxLength: 64 },
      },
    },
  },
};

export function hydrate(raw: Partial<State>): State {
  return {
    chats: raw.chats ?? 0,
    returning: raw.returning ?? 0,
    lastId: raw.lastId ?? "",
    lastAuthor: raw.lastAuthor ?? "",
    lastAuthorId: raw.lastAuthorId ?? "",
    lastRole: raw.lastRole ?? "",
    lastSubscriber: raw.lastSubscriber ?? false,
    lastTier: raw.lastTier ?? 0,
    lastTierKnown: raw.lastTierKnown ?? false,
    lastBadges: raw.lastBadges ?? [],
    lastBody: raw.lastBody ?? "",
    recent: raw.recent ?? [],
    roles: raw.roles ?? [],
    tiers: raw.tiers ?? [],
    seenIds: raw.seenIds ?? [],
  };
}

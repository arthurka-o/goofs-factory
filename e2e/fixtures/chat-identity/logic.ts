import { defineGoof } from "@goofs/goof-sdk";
import type { ChatMessage, JsonObject } from "@goofs/goof-sdk";

import { hydrate, RECENT_LIMIT, ROLE_LIMIT, SEEN_LIMIT, TIER_LIMIT } from "./state";
import type { State } from "./state";

const MAX_CHATS = 999999;
const MAX_AT_MS = 4102444800000;

function clean(value: unknown, limit: number): string {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.max(low, Math.min(high, Math.trunc(value)));
}

function pushUnique<T>(list: readonly T[], value: T, limit: number): T[] {
  if (list.includes(value)) return list.slice();
  return [...list, value].slice(-limit);
}

function badgesOf(message: ChatMessage): string[] {
  const badges = message.badges ?? [];
  return badges
    .filter((badge) => typeof badge === "string" && badge.length > 0)
    .map((badge) => badge.slice(0, 32))
    .slice(0, 16);
}

function roleOf(badges: readonly string[], isMod: boolean): string {
  if (badges.includes("broadcaster")) return "broadcaster";
  if (badges.includes("moderator") || isMod) return "moderator";
  if (badges.includes("vip")) return "vip";
  return "viewer";
}

function subscriberOf(badges: readonly string[], isSubscriber: boolean): boolean {
  return isSubscriber || badges.includes("subscriber") || badges.includes("founder");
}

function tierOf(value: unknown): number {
  return value === 1 || value === 2 || value === 3 ? value : 0;
}

export default defineGoof<State, JsonObject>({
  name: "chat-identity",
  initialState: {
    chats: 0,
    returning: 0,
    lastId: "",
    lastAuthor: "",
    lastAuthorId: "",
    lastRole: "",
    lastSubscriber: false,
    lastTier: 0,
    lastTierKnown: false,
    lastBadges: [],
    lastBody: "",
    recent: [],
    roles: [],
    tiers: [],
    seenIds: [],
  },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type !== "chat") continue;
      const state = hydrate(ctx.state);
      const message = event.message;
      const badges = badgesOf(message);
      const role = roleOf(badges, message.isMod === true);
      const subscriber = subscriberOf(badges, message.isSubscriber === true);
      const tier = tierOf(message.subscriptionTier);
      const authorId = clean(message.authorId, 64);
      const atMs = clamp(typeof event.atMs === "number" ? event.atMs : 0, 0, MAX_AT_MS);
      if (authorId.length > 0 && state.seenIds.includes(authorId)) {
        state.returning = Math.min(MAX_CHATS, state.returning + 1);
      }
      if (authorId.length > 0 && !state.seenIds.includes(authorId)) {
        state.seenIds = [...state.seenIds, authorId].slice(-SEEN_LIMIT);
      }
      state.chats = Math.min(MAX_CHATS, state.chats + 1);
      state.lastId = clean(message.id, 64);
      state.lastAuthor = clean(message.author, 64);
      state.lastAuthorId = authorId;
      state.lastRole = role;
      state.lastSubscriber = subscriber;
      state.lastTier = tier;
      state.lastTierKnown = tier > 0;
      state.lastBadges = badges;
      state.lastBody = clean(message.body, 200);
      state.recent = [
        ...state.recent,
        {
          id: state.lastId,
          author: state.lastAuthor,
          authorId,
          role,
          subscriber,
          tier,
          badges,
          body: state.lastBody,
          atMs,
        },
      ].slice(-RECENT_LIMIT);
      state.roles = pushUnique(state.roles, role, ROLE_LIMIT);
      state.tiers = pushUnique(state.tiers, tier, TIER_LIMIT);
      await ctx.setState({ ...state });
    }
  },
});

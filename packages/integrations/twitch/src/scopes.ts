/** Scopes are duplicated in apps/web/src/lib/twitch.ts (sign-in); apps/runtime/scripts/lib/twitch.ts diffs granted scopes against this list to catch drift. */
export const TWITCH_SCOPES = [
  /** Receive `channel.chat.message` over EventSub. Without it no message ever arrives. */
  "user:read:chat",
  /** `sendMessage` — a goof talking back into the channel it is reading. */
  "user:write:chat",
  /** `channel.follow` (Tier B). */
  "moderator:read:followers",
  /** `channel.subscribe` / `.subscription.gift` / `.subscription.message` (Tier B). */
  "channel:read:subscriptions",
  /** `channel.cheer` (Tier B). */
  "bits:read",
  /** `channel.channel_points_custom_reward_redemption.add` (Tier C — reserved). */
  "channel:read:redemptions",
  /** `channel.prediction.*` (Tier C — reserved). */
  "channel:read:predictions",
  /** `channel.poll.*` (Tier C — reserved). */
  "channel:read:polls",
  /** `channel.hype_train.*` (Tier C — reserved). */
  "channel:read:hype_train",
] as const;

export type TwitchScope = (typeof TWITCH_SCOPES)[number];

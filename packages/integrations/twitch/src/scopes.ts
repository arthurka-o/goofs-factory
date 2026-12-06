/**
 * The Twitch OAuth scopes this platform asks for at sign-in, and why each one.
 *
 * **The full read roadmap is requested at sign-up**, not per goof: re-auth
 * to add a scope later is real friction, and broad-scope-at-signup is the established pattern
 * (Streamlabs, StreamElements). A goof observes the stream; it does not run it — so there are
 * **no write scopes beyond chat**. No `channel:moderate`, no `channel:manage:*`.
 *
 * `apps/web/src/lib/twitch.ts` holds its own copy for the sign-in redirect — the web app and the
 * runtime deploy separately and a Next bundle should not pull in this package's Twitch client.
 * `apps/runtime/scripts/lib/twitch.ts` reads the scopes actually granted to the refreshed token
 * and diffs them against this list, so drift between the two copies is *detected* at the point it
 * would otherwise cost a stream rather than assumed away.
 */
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

/**
 * The real EventSub + Helix source is not re-exported here; it pulls in `@twurple/*` and better-sqlite3.
 * Import it from `@goofs/twitch/real`.
 */
export { TWITCH_SCOPES, type TwitchScope } from "./scopes";
export { normalizeTier } from "./normalize";
export { SimulatedTwitchSource, REHEARSAL_TWITCH_SOURCE } from "./simulated";
export type { SimulatedTwitchSourceDeps } from "./simulated";
export { TwitchSourceRouter } from "./router";

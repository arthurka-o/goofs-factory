/**
 * The real EventSub + Helix source is not re-exported here; it pulls in `@twurple/*` and better-sqlite3.
 * Import it from `@goofs/twitch/real`.
 */
export { TWITCH_SCOPES } from "./scopes";
export { normalizeTier } from "./normalize";
export { SimulatedTwitchSource } from "./simulated";
export type { SimulatedTwitchSourceDeps } from "./simulated";
export { TwitchSourceRouter } from "./router";

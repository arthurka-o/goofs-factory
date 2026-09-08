/**
 * The Twitch platform integration: scopes, the simulated source a rehearsal drives, and the
 * per-instance router that swaps between simulated and real.
 *
 * `docs/Platforms.md` lifts the platform-name ban for exactly this package — Twitch is a
 * product choice a streamer makes, not a backend swapped under them, so it is named here the
 * same way `@goofs/tts` names its vendors. The goof-facing *contract* (`TwitchContext`,
 * `TwitchSource`, the payload types) lives in `@goofs/goof-sdk`, because a doc comment there
 * is shipped to the generation model.
 *
 * The real EventSub + Helix source is **not** re-exported here — it pulls in `@twurple/*` and
 * `@goofs/db` (better-sqlite3), which nothing that only wants the simulated source or the scope
 * list should have to load. Import it from `@goofs/twitch/real`.
 */
export { TWITCH_SCOPES, type TwitchScope } from "./scopes";
export { normalizeTier } from "./normalize";
export { SimulatedTwitchSource, REHEARSAL_TWITCH_SOURCE } from "./simulated";
export type { SimulatedTwitchSourceDeps } from "./simulated";
export { TwitchSourceRouter } from "./router";

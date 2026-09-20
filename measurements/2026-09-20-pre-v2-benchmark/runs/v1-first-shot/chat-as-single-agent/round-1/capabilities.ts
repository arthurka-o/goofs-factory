import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat and speaks lines aloud. No `chat:send` — the request explicitly rules it out,
 * and the streamer has not agreed to a goof posting in their own name.
 *
 * No `pool` — picks from whoever has chatted since the last play, which is not an opt-in
 * pool.
 *
 * No `twitch:*` — no viewer count, channel events, or stream lifecycle are used.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read", "tts"];
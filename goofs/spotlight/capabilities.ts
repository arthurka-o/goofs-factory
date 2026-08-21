import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat, runs an opt-in viewer pool, speaks the selected viewer's messages, and announces
 * each pick in the channel.
 *
 * `chat:send` is the announcement on reroll, and it is listed separately from `chat:read`
 * because it posts under the streamer's own account rather than merely observing. A streamer
 * who does not want a goof talking for them can see that here — and in the scenarios generated
 * from it — instead of discovering it live.
 *
 * No `llm` — spotlight is a static goof, and every line it speaks is a viewer's own text
 * passed straight through.
 */
export const capabilities: GoofCapabilityManifest = [
  "chat:read",
  "chat:send",
  "pool",
  "tts",
];

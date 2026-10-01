import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * `chat:read` because the counter ticks on `!die` from chat, and nothing else from the
 * platform. No `chat:send` — the approved sentences never have the goof posting in the
 * streamer's own channel, so there is nothing to declare.
 *
 * No `tts`, no `audio`, no `twitch:*`. A counter on the overlay, ticked by a button and
 * a chat command, is the whole of what this is.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read"];
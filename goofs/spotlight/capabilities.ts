import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat, runs an opt-in viewer pool, and speaks the selected viewer's messages.
 *
 * **No `chat:send`, deliberately.** Spotlight used to announce each pick in the channel, which
 * meant posting under the streamer's own account — and the streamer it was running for did not
 * want a goof talking for them. The announcement is gone rather than made optional: everything
 * it conveyed is already on the overlay, where the picked viewer's name and picture appear, so
 * the line was telling chat something the stream had already shown them.
 *
 * The capability split outlived the line that motivated it, which is the right way round.
 * Spotlight now declares that it only observes chat, and a future goof that genuinely needs to
 * post has a way to say so.
 *
 * No `llm` — spotlight is a static goof, and every line it speaks is a viewer's own text
 * passed straight through.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read", "pool", "tts"];

import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat so a viewer's `!die` can move the count.
 *
 * No `chat:send` — posting in the streamer's own channel was never asked for, and that is
 * the kind of reach a streamer has to opt into sentence by sentence. Nothing else reaches
 * anywhere either: the count is a plain number, the overlay renders it, and the only
 * capability needed to keep it current is reading what chat said.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read"];
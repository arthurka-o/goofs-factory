import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat to count !a and !b votes. No TTS, LLM, pool, or chat:send — the goof only
 * observes messages and updates bars.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read"];
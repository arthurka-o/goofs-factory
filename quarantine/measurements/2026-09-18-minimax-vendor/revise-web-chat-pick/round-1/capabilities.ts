import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat and speaks the selected message. No chat:send, no pool, no llm.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read", "tts"];
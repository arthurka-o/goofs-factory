import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat to catch square shouts. No TTS, no pool, no LLM — the streamer marks the
 * board themselves.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read"];
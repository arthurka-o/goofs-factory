import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Static board goof: no chat, pool, TTS, or LLM. The streamer writes squares and marks
 * them; viewers shout in chat on their own, outside the goof.
 */
export const capabilities: GoofCapabilityManifest = [];
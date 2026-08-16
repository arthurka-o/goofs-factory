import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat, runs an opt-in viewer pool, and speaks the selected viewer's messages.
 *
 * No `llm` — spotlight is a static goof, and every line it speaks is a viewer's own text
 * passed straight through.
 */
export const capabilities: GoofCapabilityManifest = ["chat", "pool", "tts"];

import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat to know when a viewer spoke, asks a model for the pirate rewrite, and speaks the
 * rewritten line on the `pirate` speaker.
 *
 * No `chat:send` — the streamer approved these sentences one by one and never agreed to the
 * goof posting in their channel. Posting under their own account is exactly the act
 * `chat:send` names, and a bundle that declared it without approval would be talking for them
 * without their knowledge.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read", "tts", "llm"];
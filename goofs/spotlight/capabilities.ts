import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/** Spotlight never posts to chat — it only observes. The manifest intentionally omits `chat:send`. */
export const capabilities: GoofCapabilityManifest = ["chat:read", "pool", "tts", "audio"];

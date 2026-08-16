import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Nothing. No chat, no viewer pool, no TTS, no LLM.
 *
 * This empty array is the whole reason bingo is in the contract set: a goof that reaches for
 * nothing external is the strongest available evidence that the platform's lifecycle isn't
 * welded to the Twitch socket or the TTS queue. Until now that was a claim in a comment and
 * an assertion about how the fixture happens to behave. Here it is a declaration the platform
 * reads.
 */
export const capabilities: GoofCapabilityManifest = [];

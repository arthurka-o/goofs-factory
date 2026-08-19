import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/** Speech and nothing else — no chat, no pool, so the harness needs no viewers. */
export const capabilities: GoofCapabilityManifest = ["tts"];

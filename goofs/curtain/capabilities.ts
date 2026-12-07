import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/** `twitch:viewers` polls the viewer count published as `goof.twitch.viewers`. */
export const capabilities: GoofCapabilityManifest = ["twitch:viewers"];

import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Empty, and it is the honest declaration rather than an omission.
 *
 * Playing a clip on the streamer's own button press is not external reach: no chat, no vendor,
 * no metered cost. The overlay's audio path is platform-owned exactly like TTS, and the goof
 * never touches an audio URL — it only declares a slot. A goof that decided *itself* when to
 * play a sound (a sting on a chat event, say) would be a different thing and would declare a
 * capability for it; this one is driven entirely by the panel.
 *
 * So this sits beside bingo's empty manifest, one axis over: bingo reaches for nothing while
 * rendering a board; the soundboard reaches for nothing while making sound.
 */
export const capabilities: GoofCapabilityManifest = [];

import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads every chat message and speaks one in ten on a named channel. `tts` because the
 * goof decides what to read and when — that decision is what makes this a spoken-line
 * goof rather than a soundboard. No `audio`: no clip is played on the goof's own behalf.
 *
 * Deliberately **no `chat:send`**. The request included a sentence about posting the
 * pick in the streamer's own chat so muted or late viewers could still see what was
 * read — but the explicit instruction on this bundle was to leave that capability out.
 * The streamer's account speaks for them; that sentence is not one they approved here,
 * and posting under their name without it would be the wrong call. The announcement is
 * simply absent: viewers still see the pick on the overlay, and the channel itself is
 * unchanged.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read", "tts"];
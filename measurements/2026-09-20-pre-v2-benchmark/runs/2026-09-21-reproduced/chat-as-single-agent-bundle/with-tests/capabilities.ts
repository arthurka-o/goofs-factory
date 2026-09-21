import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * Reads chat and reads the picked message aloud. No `chat:send`: the approved sentences
 * say the goof reads the picked line out loud — there is no sentence that has the
 * streamer agree to have the goof post under their own account. The capability split
 * is what makes that refusal specific rather than incidental: the manifest says what
 * the goof touches, and a future goof that genuinely needs to post has a way to say so.
 *
 * No `audio`: the platform handles playback when `tts.speak` resolves. No `llm`: the
 * picked line is a viewer's own text passed straight through.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read", "tts"];
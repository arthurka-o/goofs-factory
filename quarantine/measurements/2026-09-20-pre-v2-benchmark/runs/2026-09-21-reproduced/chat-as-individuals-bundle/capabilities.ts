import type { GoofCapabilityManifest } from "@goofs/goof-sdk";

/**
 * What this bundle actually reaches for, stated so the platform can audit it.
 *
 * - `chat:read` — the only way to learn a viewer typed `!fight`. `chat.onMessage` is the
 *   platform's filtered chat stream, so reading it is one capability and is *not* the
 *   same as posting under the streamer's own account.
 *
 * - **`chat:send` is deliberately absent.** The streamer approved sentences that said
 *   nothing about the goof talking in chat on their behalf, and posting under their
 *   account is the kind of thing they agree to sentence by sentence. The roster is
 *   visible on the overlay, so a chat announcement would also be telling chat what the
 *   stream has already shown them.
 *
 * - `llm` — the round button asks the model for the narration line. The narration is
 *   the product, which is exactly what `llm.generateObject` is for: declared shape, typed
 *   return, retry once on a miss.
 *
 * - `tts` — the narration is spoken through stream audio in the `"announcer"` voice.
 *   Audio is the platform's end to end; this bundle never holds an audio URL.
 */
export const capabilities: GoofCapabilityManifest = ["chat:read", "llm", "tts"];
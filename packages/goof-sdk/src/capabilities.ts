/**
 * What a bundle declares it will reach for.
 *
 * The declaration exists because `GoofContext` hands every goof every capability. Bingo — the
 * goof that exists specifically to prove the platform assumes nothing about what a goof
 * consumes — is handed a working `llm.complete()` and `tts.speak()`. The contract harness
 * asserts bingo doesn't call them; nothing *prevents* it. That is an assertion about a
 * fixture's behaviour, not a property of the platform, and a declaration is what turns the
 * one into the other.
 *
 * Only capabilities with **external reach or metered cost** are declarable. `state`,
 * `controls` and `log` are universal, free, and always present; declaring them would be
 * ceremony that every bundle repeats and nobody reads.
 *
 * **`stats` is reserved and has no namespace on `GoofContext` yet.** The pre-M6
 * [contract dry-run](../../../docs/Contract%20Dry-Run.md) found that the viewer-count goofs
 * cannot state what they are: their whole input is the stream's own state, and the only
 * declaration available to them was `[]` — the empty array bingo uses to mean *I touch
 * nothing external*. A declaration that can assert the exact opposite of the truth is worse
 * than no declaration, which is why `capabilities.ts` is required in the first place.
 *
 * The name is reserved rather than implemented because there is still no viewer-count
 * provider to design against, and an interface whose only implementation is a fake is how the
 * first build shipped `selectedViewer`. Reserving costs nothing and is worth doing now
 * specifically because this value is stored on every definition version: a union that grows
 * later means every bundle generated before then predates it. The namespace arrives with
 * *Only N people can watch this stream*, which forces its shape honestly.
 *
 * **Reading chat and writing to it are separate capabilities**, and the asymmetry is the point.
 * `chat:read` observes; `chat:send` posts into the streamer's channel *under the streamer's own
 * account*, where viewers cannot tell it from something the streamer typed. Those are different
 * kinds of act, and a single `chat` token said only "this goof is chat-shaped" — a passive
 * reader and a goof that talks in your name declared themselves identically.
 *
 * It came up the first time a real streamer watched a real goof announce a pick in their own
 * chat and asked why it was speaking for them. The honest answer was that nothing had ever
 * asked them, and nothing could have: the declaration had no way to say it. Splitting the token
 * is what lets [Step 4 of the creation flow](../../../docs/Goof%20Creation%20Flow.md) put
 * "it will post in your chat" in front of a streamer as a sentence they can delete.
 *
 * Note what this does *not* yet do. `useCapability` warns; it does not block, and the manifest
 * is the bundle's own declaration rather than a grant the streamer issues. So the split buys
 * honesty — a goof that posts must now say so — not enforcement. A streamer-side grant is the
 * follow-up, and it is a bigger change than this one: it needs somewhere for the grant to live
 * and a decision about what a withheld capability does at the call site.
 *
 * **`audio` is the same asymmetry as chat, one namespace over.** Pressing an `audio` control is
 * not a reach — the soundboard declares nothing and is right to (see {@link
 * GoofCapabilityManifest}). But a goof that decides *itself* to play a clip — a fanfare on a
 * pick, a sting on a board reset — is acting on its own initiative through `goof.audio.play`,
 * and that is a different act even though it costs nothing and reaches no third party. The
 * declaration is what tells a streamer reading step 4 that the goof makes noise on its own.
 */
export type GoofCapability =
  | "chat:read"
  | "chat:send"
  | "pool"
  | "tts"
  | "llm"
  | "audio"
  | "stats";

export const ALL_CAPABILITIES: readonly GoofCapability[] = [
  "chat:read",
  "chat:send",
  "pool",
  "tts",
  "llm",
  "audio",
  "stats",
];

/**
 * A bundle's `capabilities.ts` export, matching the shape of the other bundle files —
 * `state.ts` exports `initialState`, `controls.ts` exports `controls`, `logic.ts`
 * default-exports `start`.
 *
 * An empty array is a meaningful declaration, not a missing one: it is bingo's sharpest
 * property stated in a form the platform can read.
 */
export type GoofCapabilityManifest = GoofCapability[];

export function isGoofCapability(value: unknown): value is GoofCapability {
  return typeof value === "string" && (ALL_CAPABILITIES as readonly string[]).includes(value);
}

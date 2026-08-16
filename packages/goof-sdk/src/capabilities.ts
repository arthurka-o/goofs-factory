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
 */
export type GoofCapability = "chat" | "pool" | "tts" | "llm";

export const ALL_CAPABILITIES: readonly GoofCapability[] = ["chat", "pool", "tts", "llm"];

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

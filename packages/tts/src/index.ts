import { createAzureProvider } from "./azure";
import { createElevenLabsProvider } from "./elevenlabs";
import { createFixtureProvider } from "./fixture";
import { createSilentProvider } from "./silent";
import { TtsNotConfiguredError, type TtsProvider } from "./types";

export * from "./types";
export { createElevenLabsProvider } from "./elevenlabs";
export { createAzureProvider } from "./azure";
export { createFixtureProvider } from "./fixture";
export { createSilentProvider } from "./silent";

/**
 * The ONLY place in this codebase allowed to talk to a TTS vendor's API.
 *
 * The same rule `@goofs/llm` holds, for the same reason: TTS spend is metered and passed
 * through with a margin, so being able to shop cost and quality per provider is a business
 * capability rather than a nicety — and the alternative is discovering the vendor's
 * vocabulary has leaked through the whole system at the moment you most want to leave.
 */
export type TtsProviderName = "elevenlabs" | "azure" | "fixture" | "silent";

const FACTORIES: Record<TtsProviderName, () => TtsProvider> = {
  elevenlabs: createElevenLabsProvider,
  azure: createAzureProvider,
  fixture: createFixtureProvider,
  silent: createSilentProvider,
};

export function readTtsProviderName(): TtsProviderName {
  const configured = process.env.TTS_PROVIDER as TtsProviderName | undefined;
  if (configured && configured in FACTORIES) return configured;
  if (configured) {
    throw new Error(
      `Unknown TTS_PROVIDER "${configured}". Expected one of: ${Object.keys(FACTORIES).join(", ")}`
    );
  }
  // Infer from whichever credentials exist, so the common case needs no extra config.
  if (process.env.ELEVENLABS_API_KEY) return "elevenlabs";
  if (process.env.AZURE_SPEECH_KEY) return "azure";
  return "silent";
}

/**
 * Resolves the configured provider, falling back to silence rather than throwing.
 *
 * A missing key must not take the runtime down or kill a live stream: the streamer loses
 * speech, keeps every goof, and gets a warning they can act on between segments.
 */
export function resolveTtsProvider(): TtsProvider {
  const name = readTtsProviderName();
  try {
    return FACTORIES[name]();
  } catch (err) {
    if (err instanceof TtsNotConfiguredError) {
      console.warn(`[tts] ${err.message} — falling back to silent audio`);
      return createSilentProvider();
    }
    throw err;
  }
}

/**
 * Whether the *operator asked for* real speech. Distinct from `provider.audible`, which says
 * whether they actually got it — the gap between the two is exactly the "you set
 * TTS_PROVIDER but no key" case, and the panel wants to name it rather than paper over it.
 */
export function isTtsRequested(): boolean {
  return readTtsProviderName() !== "silent";
}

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

/** The only place in the codebase allowed to call a TTS vendor's API. */
export type TtsProviderName = "elevenlabs" | "azure" | "fixture" | "silent";

interface ProviderSpec {
  create: () => TtsProvider;
  /** Paid vendors are listed only when their credentials exist; local providers (fixture, silent) are reachable only when named explicitly as the default. */
  credentialed: boolean;
}

const PROVIDERS: Record<TtsProviderName, ProviderSpec> = {
  elevenlabs: { create: createElevenLabsProvider, credentialed: true },
  azure: { create: createAzureProvider, credentialed: true },
  fixture: { create: createFixtureProvider, credentialed: false },
  silent: { create: createSilentProvider, credentialed: false },
};

/** TTS_PROVIDER is the fallback for voices that name no provider, not the deployment-wide vendor. */
export function readTtsProviderName(): TtsProviderName {
  const configured = process.env.TTS_PROVIDER as TtsProviderName | undefined;
  if (configured && configured in PROVIDERS) return configured;
  if (configured) {
    throw new Error(
      `Unknown TTS_PROVIDER "${configured}". Expected one of: ${Object.keys(PROVIDERS).join(", ")}`
    );
  }
  // Infer from whichever credentials exist, so the common case needs no extra config.
  if (process.env.ELEVENLABS_API_KEY) return "elevenlabs";
  if (process.env.AZURE_SPEECH_KEY) return "azure";
  return "silent";
}

export interface TtsRegistry {
  /** Used when a voice names no provider, or names one this deployment cannot reach. */
  readonly default: TtsProvider;
  /** What the panel offers, and the only names a binding may usefully carry. */
  readonly available: readonly TtsProvider[];
  get(name: string | undefined): TtsProvider;
}

export function resolveTtsRegistry(): TtsRegistry {
  const byName = new Map<string, TtsProvider>();

  // Credentialed vendors first. A vendor with no key is absent rather than an error — a box
  // configured for one vendor must not warn every boot about the one it never intended to use.
  for (const [name, spec] of Object.entries(PROVIDERS)) {
    if (!spec.credentialed) continue;
    try {
      byName.set(name, spec.create());
    } catch (err) {
      if (!(err instanceof TtsNotConfiguredError)) throw err;
    }
  }

  const fallback = resolveTtsProvider();
  if (!byName.has(fallback.name)) byName.set(fallback.name, fallback);

  return {
    default: fallback,
    available: [...byName.values()],
    /** An unknown provider name must resolve to the default, never throw: a revoked credential must not fail a live stream. */
    get: (name) => (name === undefined ? fallback : byName.get(name) ?? fallback),
  };
}

/**
 * The single provider an unbound voice falls back to, resolved with the same "never take a
 * stream down" rule as before: a named provider missing its key degrades to silence.
 */
export function resolveTtsProvider(): TtsProvider {
  const name = readTtsProviderName();
  try {
    return PROVIDERS[name].create();
  } catch (err) {
    if (err instanceof TtsNotConfiguredError) {
      console.warn(`[tts] ${err.message} — falling back to silent audio`);
      return createSilentProvider();
    }
    throw err;
  }
}

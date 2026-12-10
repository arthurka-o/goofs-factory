import { createAzureProvider, AZURE_SPEECH_KEY_ENV } from "./azure";
import { createElevenLabsProvider, ELEVENLABS_API_KEY_ENV } from "./elevenlabs";
import { createFixtureProvider } from "./fixture";
import { createSilentProvider } from "./silent";
import { TtsNotConfiguredError, type TtsProvider } from "./types";

export * from "./types";
export { createElevenLabsProvider } from "./elevenlabs";
export { createAzureProvider } from "./azure";
export { createFixtureProvider } from "./fixture";
export { createSilentProvider } from "./silent";

interface ProviderSpec {
  create: () => TtsProvider;
  /**
   * Where the credential is read from. A provider without one is local: it is never offered in
   * the picker, only reachable when named as the default.
   */
  credentialEnv: string | undefined;
}

/** The only place in the codebase allowed to call a TTS vendor's API. */
const PROVIDERS = {
  elevenlabs: { create: createElevenLabsProvider, credentialEnv: ELEVENLABS_API_KEY_ENV },
  azure: { create: createAzureProvider, credentialEnv: AZURE_SPEECH_KEY_ENV },
  fixture: { create: createFixtureProvider, credentialEnv: undefined },
  silent: { create: createSilentProvider, credentialEnv: undefined },
} satisfies Record<string, ProviderSpec>;

export type TtsProviderName = keyof typeof PROVIDERS;

/** TTS_PROVIDER is the fallback for voices that name no provider, not the deployment-wide vendor. */
export function readTtsProviderName(): TtsProviderName {
  const configured = process.env.TTS_PROVIDER;
  if (configured && configured in PROVIDERS) return configured as TtsProviderName;
  if (configured) {
    throw new Error(
      `Unknown TTS_PROVIDER "${configured}". Expected one of: ${Object.keys(PROVIDERS).join(", ")}`
    );
  }
  // Infer from whichever credentials exist, so the common case needs no extra config.
  for (const [name, spec] of Object.entries(PROVIDERS)) {
    if (spec.credentialEnv && process.env[spec.credentialEnv]) return name as TtsProviderName;
  }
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
    if (!spec.credentialEnv) continue;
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

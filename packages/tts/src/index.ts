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

interface ProviderSpec {
  create: () => TtsProvider;
  /**
   * Whether this is a paid vendor that exists only when its credentials do.
   *
   * The local providers are always constructible, so listing them unconditionally would put
   * `fixture` in a streamer's voice picker on a production box. They stay reachable by being
   * named explicitly as the default — which is what `TTS_PROVIDER=fixture` does in the
   * browser harness.
   */
  credentialed: boolean;
}

const PROVIDERS: Record<TtsProviderName, ProviderSpec> = {
  elevenlabs: { create: createElevenLabsProvider, credentialed: true },
  azure: { create: createAzureProvider, credentialed: true },
  fixture: { create: createFixtureProvider, credentialed: false },
  silent: { create: createSilentProvider, credentialed: false },
};

/**
 * Which provider a voice gets when it names none. `TTS_PROVIDER` narrowed from "the vendor
 * this platform uses" to "the vendor an unbound voice falls back to" — every voice may now
 * name its own.
 */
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

/**
 * Every provider a voice may be bound to on this deployment, plus the one an unbound voice
 * falls back to.
 *
 * **A registry rather than a single provider, because a voice alias binds to a vendor.** One
 * goof legitimately wants two speakers on two vendors — a cheap voice for the chatter nobody
 * listens closely to and an expensive one for the line that lands — and which vendor is worth
 * paying for is a judgement per role, not per deployment. A process-wide provider made that
 * unexpressible and made the `provider` column on every usage row nearly redundant, since
 * every row in a deploy carried the same value.
 *
 * It also buys failure isolation for free: one vendor being down now costs the roles bound to
 * it, not every spoken line on the platform.
 */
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
    /**
     * An unknown name resolves to the default rather than throwing. A binding outlives the
     * credentials it was made against — revoke an ElevenLabs key and every role bound to it
     * would otherwise fail mid-stream. Degrading to a different-sounding voice is the same
     * choice already made for an unbound alias, for the same reason.
     */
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

/**
 * Whether the *operator asked for* real speech. Distinct from `provider.audible`, which says
 * whether they actually got it — the gap between the two is exactly the "you set
 * TTS_PROVIDER but no key" case, and the panel wants to name it rather than paper over it.
 */
export function isTtsRequested(): boolean {
  return readTtsProviderName() !== "silent";
}

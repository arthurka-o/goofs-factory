import { createFixtureProvider } from "./fixture";
import {
  createAnthropicProvider,
  createDeepSeekProvider,
  createOpenAiProvider,
} from "./vendor";
import { LlmNotConfiguredError, type LlmProvider } from "./types";

export * from "./types";
export { createFixtureProvider } from "./fixture";
export {
  createAnthropicProvider,
  createDeepSeekProvider,
  createOpenAiProvider,
} from "./vendor";

export type LlmProviderName = "anthropic" | "openai" | "deepseek" | "fixture";

interface ProviderSpec {
  create: () => LlmProvider;
  /** Whether this is a paid vendor that exists only when its credentials do. */
  credentialed: boolean;
}

const PROVIDERS: Record<LlmProviderName, ProviderSpec> = {
  anthropic: { create: createAnthropicProvider, credentialed: true },
  openai: { create: createOpenAiProvider, credentialed: true },
  deepseek: { create: createDeepSeekProvider, credentialed: true },
  fixture: { create: createFixtureProvider, credentialed: false },
};

export function readLlmProviderName(): LlmProviderName {
  const configured = process.env.LLM_PROVIDER as LlmProviderName | undefined;
  if (configured && configured in PROVIDERS) return configured;
  if (configured) {
    throw new Error(
      `Unknown LLM_PROVIDER "${configured}". Expected one of: ${Object.keys(PROVIDERS).join(", ")}`
    );
  }
  // Infer from whichever credentials exist, so the common case needs no extra config.
  //
  // The order is arbitrary and only decides which vendor wins when several keys are present,
  // which is a configuration nobody should rely on inference to resolve — set `LLM_PROVIDER`.
  // New vendors append rather than insert, so adding one never changes what an existing `.env`
  // resolves to.
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.DEEPSEEK_API_KEY) return "deepseek";
  return "fixture";
}

/**
 * The one provider this deployment generates with.
 *
 * A single provider rather than a registry, which is where this deliberately stops short of
 * `@goofs/tts`. That package needs a registry because a *voice alias binds to a vendor* — one
 * goof legitimately wants a cheap voice for filler and an expensive one for the line that
 * lands. Nothing binds an LLM call to a vendor per call today: there is no alias, no per-role
 * choice, and no caller that would use one. Building the registry anyway would be designing
 * an abstraction against zero demand for it. When something does bind — a goof choosing a
 * cheap model for classification and a strong one for the punchline — this becomes
 * `resolveLlmRegistry` and looks exactly like the TTS one.
 *
 * Falls back to the fixture rather than throwing, so a fresh checkout runs the whole
 * generation path with no keys. `real` on the returned provider is how a caller tells the
 * difference, and the panel is expected to say so rather than implying generation works.
 */
export function resolveLlmProvider(): LlmProvider {
  const name = readLlmProviderName();
  const spec = PROVIDERS[name];
  try {
    return spec.create();
  } catch (err) {
    if (err instanceof LlmNotConfiguredError && spec.credentialed) {
      console.warn(`[llm] ${name} is not configured (${err.message}) — falling back to fixture`);
      return createFixtureProvider();
    }
    throw err;
  }
}

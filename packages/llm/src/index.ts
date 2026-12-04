import { createFixtureProvider } from "./fixture";
import {
  createAnthropicProvider,
  createDeepSeekProvider,
  createMinimaxProvider,
  createOpenAiProvider,
} from "./vendor";
import { LlmNotConfiguredError, type LlmProvider, type LlmVendor } from "./types";

export * from "./types";
export { createFixtureProvider } from "./fixture";
export {
  createAnthropicProvider,
  createDeepSeekProvider,
  createMinimaxProvider,
  createOpenAiProvider,
  parseAnswerAsText,
  schemaFooter,
  usageOf,
} from "./vendor";

export type LlmProviderName = "anthropic" | "openai" | "deepseek" | "minimax" | "fixture";

/**
 * What a call is *for*, which is the platform's own vocabulary and deliberately not a model id.
 *
 * A model id names a vendor's product, and nothing above `@goofs/llm` may say one — so a caller
 * that wants the cheap model asks for the cheap *job* and this decides what that means.
 *
 * - `draft` — scenario drafting, and only that. On `deepseek-v4-flash` it held both rules
 *   `scenario-probe` checks, on all five drafts, while halving the wait a streamer sits through
 *   before the review screen appears.
 * - `default` — everything else, and the two neighbours it would be tempting to add are the
 *   evidence for keeping the role this narrow. **Triage stays here**: on flash the ten-case
 *   battery scored 8/10 where the default model scores 10/10 twice over, and re-running the
 *   two misses individually got both right — so it is not wrong about them, it is
 *   *inconsistent* about them, which is worse for the one call that can end a generation. It
 *   was also only ever worth about $0.0002 a description. **A generation round stays here**
 *   too, because a weaker model there is a false economy: cheaper rounds are worse rounds and
 *   a worse round is another whole round.
 *
 * So this is one role, not a tier. Add another when a measurement asks for it.
 */
export type LlmRole = "default" | "draft";

interface ProviderSpec {
  create: (model?: string) => LlmProvider;
  /** Whether this is a paid vendor that exists only when its credentials do. */
  credentialed: boolean;
}

const PROVIDERS: Record<LlmProviderName, ProviderSpec> = {
  anthropic: { create: createAnthropicProvider, credentialed: true },
  openai: { create: createOpenAiProvider, credentialed: true },
  deepseek: { create: createDeepSeekProvider, credentialed: true },
  minimax: { create: createMinimaxProvider, credentialed: true },
  // The fixture has one canned bank and no model to choose; a role means nothing to it.
  fixture: { create: () => createFixtureProvider(), credentialed: false },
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
  if (process.env.MINIMAX_API_KEY) return "minimax";
  return "fixture";
}

/**
 * The one provider this deployment generates with.
 *
 * One vendor, chosen per deployment; one *model* per role within it. This used to say a
 * registry would be premature — that nothing bound an LLM call to a model rather than to the
 * deployment, so building the choice would be designing against zero demand. Something does
 * now: scenario drafting and everything else want different models for measured reasons, so
 * the role argument exists and `LlmRole` says what it means.
 *
 * It stops well short of `@goofs/tts`, which resolves a *vendor* per alias because one goof
 * legitimately wants a cheap voice for filler and an expensive one for the line that lands.
 * Here the vendor is still one per deployment: a role picks a model inside it, and nothing has
 * yet wanted two vendors at once. When something does, this grows the way that one did.
 *
 * Falls back to the fixture rather than throwing, so a fresh checkout runs the whole
 * generation path with no keys. `real` on the returned provider is how a caller tells the
 * difference, and the panel is expected to say so rather than implying generation works.
 */
export function resolveLlmProvider(role: LlmRole = "default"): LlmProvider {
  const name = readLlmProviderName();
  const spec = PROVIDERS[name];
  const model = role === "draft" ? process.env.LLM_MODEL_DRAFT : undefined;
  try {
    return spec.create(model);
  } catch (err) {
    if (err instanceof LlmNotConfiguredError && spec.credentialed) {
      console.warn(`[llm] ${name} is not configured (${err.message}) — falling back to fixture`);
      return createFixtureProvider();
    }
    throw err;
  }
}

/** Unit A. The same choice of vendor and model, as the harness's model port needs it. */
export function resolveLlmVendor(_role: LlmRole = "default"): LlmVendor {
  throw new Error("not implemented");
}

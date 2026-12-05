import { createFixtureProvider } from "./fixture";
import { createDeepSeekProvider, createLlmVendor, parseAnswerAsText, schemaFooter, usageOf } from "./vendor";
import { LlmNotConfiguredError, type LlmProvider, type LlmVendor } from "./types";

export * from "./types";
export { createFixtureProvider } from "./fixture";
export { createDeepSeekProvider, createLlmVendor, parseAnswerAsText, schemaFooter, usageOf } from "./vendor";

/** Adding a vendor appends here, so inference below never changes what an existing `.env` resolves to. */
const NAMES = ["anthropic", "openai", "deepseek", "minimax", "fixture"] as const;

export type LlmProviderName = (typeof NAMES)[number];

/**
 * What a call is *for* — the platform's own vocabulary, deliberately not a model id, because nothing
 * above this package may say one.
 *
 * - `draft` — scenario drafting, and only that: on `deepseek-v4-flash` it held both rules
 *   the scenarios battery checks while halving the wait before the review screen appears.
 * - `default` — everything else. Triage stays here because on flash the ten-case battery scored 8/10
 *   where the default model scores 10/10 twice over: not wrong about the misses, *inconsistent* about
 *   them, which is worse for the one call that can end a generation. A generation round stays here
 *   too, because a weaker model there is a false economy — a worse round is another whole round.
 */
export type LlmRole = "default" | "draft";

export function readLlmProviderName(): LlmProviderName {
  const configured = process.env.LLM_PROVIDER;
  if (configured !== undefined && (NAMES as readonly string[]).includes(configured)) {
    return configured as LlmProviderName;
  }
  if (configured) {
    throw new Error(`Unknown LLM_PROVIDER "${configured}". Expected one of: ${NAMES.join(", ")}`);
  }
  // Infer from whichever credentials exist, so the common case needs no extra config. The order only
  // decides which vendor wins when several keys are present — a configuration nobody should rely on
  // inference to resolve, so set `LLM_PROVIDER`.
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.DEEPSEEK_API_KEY) return "deepseek";
  if (process.env.MINIMAX_API_KEY) return "minimax";
  return "fixture";
}

/**
 * The one vendor this deployment generates with, in both faces: what a *running goof* is handed, and
 * what the harness's model port drives. Falls back to the fixture rather than throwing, so a fresh
 * checkout runs the whole path with no keys; `real` is how a caller tells the difference.
 */
function resolve(role: LlmRole): LlmProvider & LlmVendor {
  const name = readLlmProviderName();
  // The fixture has one canned bank and no model to choose; a role means nothing to it.
  const model = role === "draft" ? process.env.LLM_MODEL_DRAFT : undefined;
  try {
    return name === "fixture" ? fixture() : createLlmVendor(name, model);
  } catch (err) {
    if (!(err instanceof LlmNotConfiguredError)) throw err;
    console.warn(`[llm] ${name} is not configured (${err.message}) — falling back to fixture`);
    return fixture();
  }
}

/** The canned stand-in, with the one thing it has no model for spelled out. */
function fixture(): LlmProvider & LlmVendor {
  return { ...createFixtureProvider(), reasoning: () => undefined, answer: "tool" };
}

/**
 * The provider a *running goof* is handed — and, because one registration builds one object, the
 * vendor face as well. A running goof only ever calls the provider methods; the harness's model
 * port wants the vendor face, and both come from the same resolved vendor.
 */
export function resolveLlmProvider(role: LlmRole = "default"): LlmProvider & LlmVendor {
  return resolve(role);
}

/** The same choice of vendor and model, as the harness's model port needs it. */
export function resolveLlmVendor(role: LlmRole = "default"): LlmProvider & LlmVendor {
  return resolveLlmProvider(role);
}

import { createFixtureProvider } from "./fixture";
import { createLlmVendor } from "./vendor";
import { LlmNotConfiguredError, type LlmProvider, type LlmVendor } from "./types";

export * from "./types";
export { createFixtureProvider } from "./fixture";
export { createDeepSeekProvider, createLlmVendor, parseAnswerAsText, schemaFooter, usageOf } from "./vendor";

/** Adding a vendor appends here, so inference below never changes what an existing `.env` resolves to. */
const NAMES = ["anthropic", "openai", "deepseek", "minimax", "fixture"] as const;

export type LlmProviderName = (typeof NAMES)[number];

/** Role names are platform vocabulary, never model ids; nothing above this package may name a model. */
export type LlmRole = "default" | "draft";

export function readLlmProviderName(): LlmProviderName {
  const configured = process.env.LLM_PROVIDER;
  if (configured !== undefined && (NAMES as readonly string[]).includes(configured)) {
    return configured as LlmProviderName;
  }
  if (configured) {
    throw new Error(`Unknown LLM_PROVIDER "${configured}". Expected one of: ${NAMES.join(", ")}`);
  }
  // Precedence when several vendor keys are present is arbitrary — set `LLM_PROVIDER` to choose explicitly.
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.DEEPSEEK_API_KEY) return "deepseek";
  if (process.env.MINIMAX_API_KEY) return "minimax";
  return "fixture";
}

/** Falls back to the fixture rather than throwing when a vendor is unconfigured; `real` on the vendor face tells them apart. */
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

export function resolveLlmProvider(role: LlmRole = "default"): LlmProvider & LlmVendor {
  return resolve(role);
}

/** The same choice of vendor and model, as the harness's model port needs it. */
export function resolveLlmVendor(role: LlmRole = "default"): LlmProvider & LlmVendor {
  return resolveLlmProvider(role);
}

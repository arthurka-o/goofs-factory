import {
  generateText as aiGenerateText,
  generateObject as aiGenerateObject,
  NoObjectGeneratedError,
  type LanguageModel,
} from "ai";

import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenAI } from "@ai-sdk/openai";
import {
  LlmNotConfiguredError,
  type GenerateObjectOptions,
  type GenerateTextOptions,
  type LlmCompletion,
  type LlmObjectCompletion,
  type LlmProvider,
  type LlmUsage,
  type ReasoningEffort,
  LlmAnswerUnusableError,
} from "./types";

/**
 * The ONLY file in this codebase allowed to import a vendor AI SDK package.
 *
 * Every real vendor shares this one file, unlike `@goofs/tts` where each vendor gets its own.
 * That is not inconsistency: Azure and ElevenLabs are different HTTP APIs with different auth
 * and different audio formats, whereas Anthropic, OpenAI, and DeepSeek are all reached through
 * the *same* `ai` package behind the same call shape, so a file each would be the same forty
 * lines three times over with one factory function swapped. When a vendor arrives that does not
 * fit `ai`, it gets its own file and this comment stops applying.
 *
 * DeepSeek is what turned the three parallel `Record<VendorName, …>` maps this file used to
 * carry into the one table below. Three maps keyed by the same union drift the moment a fourth
 * vendor is added and only two of them get edited.
 */

type VendorName = "anthropic" | "openai" | "deepseek";

/**
 * The shape `ai` forwards to a vendor untouched: one bag of settings per provider id.
 *
 * Declared structurally here rather than imported from `@ai-sdk/provider-utils`, which is in
 * the tree only transitively — taking a direct dependency on a sub-package for one type alias
 * buys a version to keep in step and nothing else.
 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type ProviderOptions = Record<string, Record<string, JsonValue>>;

interface VendorSpec {
  /** Where this vendor's key is read from. Also what the fallback warning names. */
  apiKeyEnv: string;
  /** Used when `LLM_MODEL` is unset. See the note on `LLM_MODEL` being vendor-blind. */
  defaultModel: string;
  createModel: (apiKey: string, modelId: string) => LanguageModel;
  /**
   * Translates `ReasoningEffort` into this vendor's own spelling of it, as the
   * `providerOptions` entry the `ai` package forwards untouched.
   *
   * Returning `undefined` means "this vendor has no such control" and is a legitimate answer,
   * not a gap to fill later: a caller asking for `"none"` on a model that cannot stop thinking
   * gets a model that thinks, and the usage row will say so. Better that than pretending the
   * request was honoured — which is the failure mode the whole `real` flag exists to avoid.
   */
  reasoningOptions?: (effort: ReasoningEffort) => ProviderOptions | undefined;
}

const VENDORS: Record<VendorName, VendorSpec> = {
  anthropic: {
    apiKeyEnv: "ANTHROPIC_API_KEY",
    defaultModel: "claude-sonnet-5",
    createModel: (apiKey, modelId) => createAnthropic({ apiKey })(modelId),
  },
  openai: {
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-5",
    createModel: (apiKey, modelId) => createOpenAI({ apiKey })(modelId),
  },
  /**
   * DeepSeek speaks an OpenAI-compatible API, so `createOpenAI({ baseURL })` would connect.
   * `@ai-sdk/deepseek` is used instead because it is the thing that knows where the
   * compatibility stops: it declines to send `response_format: json_schema` (which DeepSeek
   * does not honour) and it reads `prompt_cache_hit_tokens`, which the OpenAI mapping has no
   * field for and would silently drop from our usage rows.
   *
   * `deepseek-chat` rather than `deepseek-reasoner` as the default: every caller today —
   * rehearsal chatter, and a goof's `llm.generateObject` — wants a fast cheap answer, and
   * `LLM_MODEL=deepseek-reasoner` is one line away for a caller that wants the other thing.
   *
   * `deepseek-chat` is an alias, not a model: probing it billed as `deepseek-v4-flash`. That is
   * why `usageOf` records the model the *response* names rather than the one asked for — the
   * alias is free to move under us, and a rate hangs off the concrete SKU.
   */
  deepseek: {
    apiKeyEnv: "DEEPSEEK_API_KEY",
    defaultModel: "deepseek-chat",
    createModel: (apiKey, modelId) => createDeepSeek({ apiKey })(modelId),
    /**
     * V4 thinks by default at `high` effort and bills the chain of thought inside
     * `completion_tokens` — as output, the priciest and only uncached side of a call.
     *
     * `disabled` rather than an effort of none, because they are different parameters here:
     * the effort scale has no zero, and turning thinking off is its own switch.
     */
    reasoningOptions: (effort): ProviderOptions => ({
      deepseek:
        effort === "none"
          ? { thinking: { type: "disabled" } }
          : { thinking: { type: "enabled" }, reasoningEffort: effort },
    }),
  },
};

export function createAnthropicProvider(model?: string): LlmProvider {
  return createVendorProvider("anthropic", model);
}

export function createOpenAiProvider(model?: string): LlmProvider {
  return createVendorProvider("openai", model);
}

export function createDeepSeekProvider(model?: string): LlmProvider {
  return createVendorProvider("deepseek", model);
}

function createVendorProvider(vendor: VendorName, override?: string): LlmProvider {
  const spec = VENDORS[vendor];
  const apiKey = process.env[spec.apiKeyEnv];
  if (!apiKey) {
    throw new LlmNotConfiguredError(`${spec.apiKeyEnv} is not set`);
  }

  /**
   * `LLM_MODEL` is vendor-blind, and deliberately stays that way: one deployment generates
   * with one provider, so a per-vendor override would be config for a case that does not
   * exist. The cost is that a leftover `LLM_MODEL` from a previous vendor is sent verbatim to
   * the new one and rejected at the first call. That failure is loud and names the model, so
   * it is a trap that reports itself rather than a silent wrong answer.
   *
   * `override` is a *role* asking for a different model of the same vendor — see `LlmRole`.
   * It wins over `LLM_MODEL` because it is the more specific answer to "which model", and an
   * unset one falls through to exactly the behaviour that was here before.
   */
  const modelId = override || process.env.LLM_MODEL || spec.defaultModel;
  const model = spec.createModel(apiKey, modelId);

  return {
    name: vendor,
    real: true,
    model: modelId,

    async generateText(opts: GenerateTextOptions): Promise<LlmCompletion> {
      const result = await aiGenerateText({
        model,
        system: opts.system,
        prompt: opts.prompt,
        maxOutputTokens: opts.maxOutputTokens ?? 4096,
        ...reasoningFor(spec, opts.reasoning),
      });
      return { text: result.text, usage: usageOf(vendor, modelId, result) };
    },

    /**
     * Not every vendor enforces the schema the same way, and the difference is visible to
     * callers. Anthropic and OpenAI constrain decoding to the schema itself; DeepSeek is put
     * into plain JSON mode with the schema injected into the system prompt, so it can return
     * well-formed JSON of the wrong shape and fail validation here. Nothing is retried at this
     * layer — retry and repair are platform policy, per this package's contract — but a caller
     * that treats a schema violation as impossible is wrong on DeepSeek.
     */
    async generateObject<T>(
      opts: GenerateObjectOptions<T>
    ): Promise<LlmObjectCompletion<T>> {
      try {
        const result = await aiGenerateObject({
          model,
          system: opts.system,
          prompt: opts.prompt,
          schema: opts.schema,
          ...reasoningFor(spec, opts.reasoning),
          // No `?? 4096` fallback, unlike `generateText`. That default is right for a goof
          // asking for a line of speech and catastrophic for a bundle, which legitimately runs
          // to five figures — every caller of this method decides its own ceiling or gets the
          // vendor's, and none of them should silently get a text-shaped one.
          maxOutputTokens: opts.maxOutputTokens,
        });
        return { object: result.object as T, usage: usageOf(vendor, modelId, result) };
      } catch (err) {
        /**
         * A completed call whose answer did not parse. Translated rather than propagated: this
         * is the only file allowed to know a vendor SDK's error classes, and the usage riding on
         * this one is the difference between recorded spend and money that vanishes.
         *
         * Everything else — auth, balance, transport — is rethrown untouched. Those produced no
         * tokens, and dressing them up as a billed failure would put rows in the ledger for
         * calls that never ran.
         */
        if (!NoObjectGeneratedError.isInstance(err)) throw err;
        throw new LlmAnswerUnusableError(
          `${vendor}/${modelId} answered outside the requested schema`,
          {
            cause: err,
            text: err.text,
            usage:
              err.usage === undefined || err.response === undefined
                ? undefined
                : usageOf(vendor, modelId, { usage: err.usage, response: err.response }),
          }
        );
      }
    },
  };
}

/**
 * A provider may report no counts at all. Zero rather than undefined: an unpriced call is
 * still a call that happened, and a row of zeroes is visibly wrong in a way a missing row is
 * not — which is the failure worth being able to see.
 */
/**
 * Spread into a call rather than assigned, so a caller that asked for nothing and a vendor that
 * offers nothing both leave `providerOptions` entirely absent.
 */
function reasoningFor(
  spec: VendorSpec,
  effort: ReasoningEffort | undefined
): { providerOptions?: ProviderOptions } {
  if (effort === undefined || spec.reasoningOptions === undefined) return {};
  const options = spec.reasoningOptions(effort);
  return options === undefined ? {} : { providerOptions: options };
}

function usageOf(
  provider: string,
  requestedModel: string,
  result: {
    usage: {
      inputTokens?: number;
      outputTokens?: number;
      inputTokenDetails?: { cacheReadTokens?: number };
      outputTokenDetails?: { reasoningTokens?: number };
    };
    response: { modelId: string };
  }
): LlmUsage {
  // `cacheReadTokens` is part of `inputTokens`, not extra to it, so it is carried across
  // as-is and never added in. Left undefined when the vendor said nothing — see `LlmUsage`.
  const cached = result.usage.inputTokenDetails?.cacheReadTokens;
  const reasoning = result.usage.outputTokenDetails?.reasoningTokens;
  return {
    provider,
    model: result.response.modelId || requestedModel,
    inputTokens: result.usage.inputTokens ?? 0,
    outputTokens: result.usage.outputTokens ?? 0,
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
  };
}

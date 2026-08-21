import {
  generateText as aiGenerateText,
  generateObject as aiGenerateObject,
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

interface VendorSpec {
  /** Where this vendor's key is read from. Also what the fallback warning names. */
  apiKeyEnv: string;
  /** Used when `LLM_MODEL` is unset. See the note on `LLM_MODEL` being vendor-blind. */
  defaultModel: string;
  createModel: (apiKey: string, modelId: string) => LanguageModel;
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
  },
};

export function createAnthropicProvider(): LlmProvider {
  return createVendorProvider("anthropic");
}

export function createOpenAiProvider(): LlmProvider {
  return createVendorProvider("openai");
}

export function createDeepSeekProvider(): LlmProvider {
  return createVendorProvider("deepseek");
}

function createVendorProvider(vendor: VendorName): LlmProvider {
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
   */
  const modelId = process.env.LLM_MODEL || spec.defaultModel;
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
      const result = await aiGenerateObject({
        model,
        system: opts.system,
        prompt: opts.prompt,
        schema: opts.schema,
      });
      return { object: result.object as T, usage: usageOf(vendor, modelId, result) };
    },
  };
}

/**
 * A provider may report no counts at all. Zero rather than undefined: an unpriced call is
 * still a call that happened, and a row of zeroes is visibly wrong in a way a missing row is
 * not — which is the failure worth being able to see.
 */
function usageOf(
  provider: string,
  requestedModel: string,
  result: {
    usage: { inputTokens?: number; outputTokens?: number };
    response: { modelId: string };
  }
): LlmUsage {
  return {
    provider,
    model: result.response.modelId || requestedModel,
    inputTokens: result.usage.inputTokens ?? 0,
    outputTokens: result.usage.outputTokens ?? 0,
  };
}

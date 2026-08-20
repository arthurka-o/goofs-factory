import { generateText as aiGenerateText, generateObject as aiGenerateObject } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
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
 * Both real vendors share one file, unlike `@goofs/tts` where each vendor gets its own. That
 * is not inconsistency: Azure and ElevenLabs are different HTTP APIs with different auth and
 * different audio formats, whereas Anthropic and OpenAI are reached through the *same* `ai`
 * package behind the same call shape, so a file each would be the same forty lines twice with
 * one factory function swapped. When a vendor arrives that does not fit `ai`, it gets its own
 * file and this comment stops applying.
 */

type VendorName = "anthropic" | "openai";

const DEFAULT_MODELS: Record<VendorName, string> = {
  anthropic: "claude-sonnet-5",
  openai: "gpt-5",
};

const API_KEY_ENV: Record<VendorName, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

export function createAnthropicProvider(): LlmProvider {
  return createVendorProvider("anthropic");
}

export function createOpenAiProvider(): LlmProvider {
  return createVendorProvider("openai");
}

function createVendorProvider(vendor: VendorName): LlmProvider {
  const apiKey = process.env[API_KEY_ENV[vendor]];
  if (!apiKey) {
    throw new LlmNotConfiguredError(`${API_KEY_ENV[vendor]} is not set`);
  }

  const modelId = process.env.LLM_MODEL || DEFAULT_MODELS[vendor];
  const model =
    vendor === "anthropic"
      ? createAnthropic({ apiKey })(modelId)
      : createOpenAI({ apiKey })(modelId);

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

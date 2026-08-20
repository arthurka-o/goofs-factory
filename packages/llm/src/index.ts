import { generateText as aiGenerateText, generateObject as aiGenerateObject } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import type { z } from "zod";

/**
 * The ONLY place in this codebase allowed to import a vendor AI SDK package.
 * Codegen, primitives, and dry-mode chatter generation all go through the
 * functions below so swapping providers is an env var change, not a rewrite.
 */

export type LlmProvider = "anthropic" | "openai";

export interface LlmConfig {
  provider: LlmProvider;
  model: string;
}

function readConfig(): LlmConfig {
  const provider = (process.env.LLM_PROVIDER as LlmProvider) || "anthropic";
  const model =
    process.env.LLM_MODEL ||
    (provider === "anthropic" ? "claude-sonnet-5" : "gpt-5");
  return { provider, model };
}

function resolveModel(config: LlmConfig) {
  if (config.provider === "anthropic") {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new LlmNotConfiguredError("ANTHROPIC_API_KEY is not set");
    }
    return createAnthropic({ apiKey })(config.model);
  }
  if (config.provider === "openai") {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new LlmNotConfiguredError("OPENAI_API_KEY is not set");
    }
    return createOpenAI({ apiKey })(config.model);
  }
  throw new Error(`Unknown LLM_PROVIDER: ${config.provider}`);
}

export class LlmNotConfiguredError extends Error {}

export interface GenerateTextOptions {
  system?: string;
  prompt: string;
  maxOutputTokens?: number;
}

/**
 * What the call actually cost, as the vendor counted it.
 *
 * Reported rather than estimated, because the two disagree in ways that matter: a character
 * count taken from the prompt misses the system prompt, misses the completion entirely, and
 * is not what anyone bills on. `model` is the model that *answered* — which is not always the
 * one asked for, since a provider may resolve an alias — and it is the field the rate hangs
 * off, so a usage record without it is unpriceable.
 */
export interface LlmUsage {
  provider: LlmProvider;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmCompletion {
  text: string;
  usage: LlmUsage;
}

/**
 * Returns usage alongside the text rather than just the text: spend is metered and marked up
 * ([Business Model](../../../docs/Business%20Model.md)), and the only place the real token
 * counts exist is the vendor's response — which is inside this package, the one file allowed
 * to see it. A caller that had to estimate would be estimating from the wrong quantity.
 */
export async function llmGenerateText(
  opts: GenerateTextOptions
): Promise<LlmCompletion> {
  const config = readConfig();
  const model = resolveModel(config);
  const result = await aiGenerateText({
    model,
    system: opts.system,
    prompt: opts.prompt,
    maxOutputTokens: opts.maxOutputTokens ?? 4096,
  });
  return { text: result.text, usage: usageOf(config, result) };
}

/**
 * A provider may report no counts at all. Zero rather than undefined: an unpriced call is
 * still a call that happened, and a row of zeroes is visibly wrong in a way a missing row is
 * not — which is the failure worth being able to see.
 */
function usageOf(
  config: LlmConfig,
  result: {
    usage: { inputTokens?: number; outputTokens?: number };
    response: { modelId: string };
  }
): LlmUsage {
  return {
    provider: config.provider,
    model: result.response.modelId || config.model,
    inputTokens: result.usage.inputTokens ?? 0,
    outputTokens: result.usage.outputTokens ?? 0,
  };
}

export interface GenerateObjectOptions<T> {
  system?: string;
  prompt: string;
  schema: z.ZodType<T>;
}

export interface LlmObjectCompletion<T> {
  object: T;
  usage: LlmUsage;
}

export async function llmGenerateObject<T>(
  opts: GenerateObjectOptions<T>
): Promise<LlmObjectCompletion<T>> {
  const config = readConfig();
  const model = resolveModel(config);
  const result = await aiGenerateObject({
    model,
    system: opts.system,
    prompt: opts.prompt,
    schema: opts.schema,
  });
  return { object: result.object, usage: usageOf(config, result) };
}

export function isLlmConfigured(): boolean {
  try {
    resolveModel(readConfig());
    return true;
  } catch {
    return false;
  }
}

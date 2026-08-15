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

export async function llmGenerateText(
  opts: GenerateTextOptions
): Promise<string> {
  const config = readConfig();
  const model = resolveModel(config);
  const result = await aiGenerateText({
    model,
    system: opts.system,
    prompt: opts.prompt,
    maxOutputTokens: opts.maxOutputTokens ?? 4096,
  });
  return result.text;
}

export interface GenerateObjectOptions<T> {
  system?: string;
  prompt: string;
  schema: z.ZodType<T>;
}

export async function llmGenerateObject<T>(
  opts: GenerateObjectOptions<T>
): Promise<T> {
  const config = readConfig();
  const model = resolveModel(config);
  const result = await aiGenerateObject({
    model,
    system: opts.system,
    prompt: opts.prompt,
    schema: opts.schema,
  });
  return result.object;
}

export function isLlmConfigured(): boolean {
  try {
    resolveModel(readConfig());
    return true;
  } catch {
    return false;
  }
}

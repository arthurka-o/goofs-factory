import { z } from "zod";
import { generateObject, generateText, type LanguageModel, type LanguageModelUsage } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenAI } from "@ai-sdk/openai";
import { LlmNotConfiguredError, type GenerateObjectOptions, type GenerateTextOptions, type LlmProvider, type LlmUsage, type LlmVendor, type ProviderOptions, type ReasoningEffort } from "./types";

interface VendorSpec {
  /** Where the key is read from. Also what the fallback warning names. */
  apiKeyEnv: string;
  defaultModel: string;
  createModel: (apiKey: string, modelId: string) => LanguageModel;
  /**
   * This vendor's spelling of an effort. Undefined is a legitimate answer — "no such control" — and
   * a caller asking for `"none"` then gets a model that thinks, which the usage row will say.
   */
  reasoningOptions?: (effort: ReasoningEffort) => ProviderOptions | undefined;
  /** True means the schema goes at the end of the prompt, not the front: prefix caches key on leading bytes, so a leading schema gives every call shape its own cache entry. */
  schemaLeadsTheRequest?: boolean;
  /** Effort to use instead of the caller's where thinking breaks a parseable answer. */
  jsonSafeReasoning?: ReasoningEffort;
}

/** Only this file may import a vendor AI SDK package; a vendor that does not fit the `ai` call shape gets its own file. */
export const VENDORS = {
  anthropic: {
    apiKeyEnv: "ANTHROPIC_API_KEY",
    defaultModel: "claude-sonnet-5",
    createModel: (apiKey, modelId): LanguageModel => createAnthropic({ apiKey })(modelId),
  },
  openai: {
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-5",
    createModel: (apiKey, modelId): LanguageModel => createOpenAI({ apiKey })(modelId),
  },
  /** `@ai-sdk/deepseek`, not the OpenAI-compat mapping: that one sends an unsupported `response_format` and drops `prompt_cache_hit_tokens`. */
  deepseek: {
    apiKeyEnv: "DEEPSEEK_API_KEY",
    defaultModel: "deepseek-chat",
    createModel: (apiKey, modelId): LanguageModel => createDeepSeek({ apiKey })(modelId),
    schemaLeadsTheRequest: true,
    // The effort scale has no zero here: turning thinking off is its own switch.
    reasoningOptions: (effort) => ({
      deepseek:
        effort === "none"
          ? { thinking: { type: "disabled" } }
          : { thinking: { type: "enabled" }, reasoningEffort: effort },
    }),
  },
  /**
   * `MiniMax-M3` answers structured output as plain text, not via tools.
   * Its adaptive thinking burns the output budget: only `"none"` leaves a parseable answer.
   */
  minimax: {
    apiKeyEnv: "MINIMAX_API_KEY",
    defaultModel: "MiniMax-M3",
    createModel: (apiKey, modelId): LanguageModel =>
      createAnthropic({
        apiKey,
        baseURL: "https://api.minimax.io/anthropic/v1",
        // What the SDK stamps on warnings and telemetry; the default reads as if MiniMax were Anthropic.
        name: "minimax.messages",
      })(modelId),
    schemaLeadsTheRequest: true,
    jsonSafeReasoning: "none",
    reasoningOptions: (effort) => ({
      anthropic: { thinking: { type: effort === "none" ? "disabled" : "adaptive" } },
    }),
  },
} satisfies Record<string, VendorSpec>;

export type LlmVendorName = keyof typeof VENDORS;

/**
 * DeepSeek under its own name. Every other vendor is reached through `createLlmVendor`; this
 * alias is what the package's own test reaches for.
 */
export function createDeepSeekProvider(model?: string): LlmProvider {
  return createVendor("deepseek", model);
}

/** The same registration, as the harness's model port needs it. */
export function createLlmVendor(vendor: LlmVendorName, override?: string): LlmProvider & LlmVendor {
  return createVendor(vendor, override);
}

function createVendor(vendor: LlmVendorName, override?: string): LlmProvider & LlmVendor {
  const spec: VendorSpec = VENDORS[vendor];
  const apiKey = process.env[spec.apiKeyEnv];
  if (!apiKey) throw new LlmNotConfiguredError(`${spec.apiKeyEnv} is not set`);
  /** `LLM_MODEL` is vendor-blind: a leftover value from another vendor is rejected at the first call, naming the model. */
  const modelId = override || process.env.LLM_MODEL || spec.defaultModel;
  const model = spec.createModel(apiKey, modelId);

  return {
    name: vendor,
    model: modelId,
    real: true,
    languageModel: model,
    reasoning: (effort) => reasoningFor(spec, effort).providerOptions,
    answer: spec.schemaLeadsTheRequest ? "json" : "tool",
    // Set together: a vendor that answers in text is a vendor that has to be told the schema.
    ...(spec.schemaLeadsTheRequest ? { schemaFooter } : {}),
    ...(spec.jsonSafeReasoning === undefined ? {} : { reasoningDefault: spec.jsonSafeReasoning }),

    async generateText(opts: GenerateTextOptions) {
      const started = Date.now();
      const result = await generateText({
        model,
        system: opts.system,
        prompt: opts.prompt,
        maxOutputTokens: opts.maxOutputTokens ?? 4096,
        ...temperatureFor(opts.temperature),
        ...reasoningFor(spec, opts.reasoning),
      });
      return {
        text: result.text,
        usage: timed(usageOf(vendor, modelId, result.usage, result.response.modelId), started),
      };
    },

    async generateObject<T>(opts: GenerateObjectOptions<T>) {
      const started = Date.now();
      const call = {
        model,
        system: opts.system,
        maxOutputTokens: opts.maxOutputTokens,
        ...temperatureFor(opts.temperature),
        ...reasoningFor(spec, opts.reasoning),
      };
      if (spec.schemaLeadsTheRequest) {
        const result = await generateText({ ...call, prompt: opts.prompt + schemaFooter(opts.schema) });
        const usage = timed(usageOf(vendor, modelId, result.usage, result.response.modelId), started);
        return { object: parseAnswerAsText(result.text, opts.schema, vendor, modelId) as T, usage };
      }
      const result = await generateObject({ ...call, prompt: opts.prompt, schema: opts.schema });
      return {
        object: result.object as T,
        usage: timed(usageOf(vendor, modelId, result.usage, result.response.modelId), started),
      };
    },
  };
}

/** Spread into a call, so "asked for nothing" and "offers nothing" both leave `providerOptions` absent. */
function reasoningFor(spec: VendorSpec, effort: ReasoningEffort | undefined): { providerOptions?: ProviderOptions } {
  const options = effort === undefined ? undefined : spec.reasoningOptions?.(effort);
  return options === undefined ? {} : { providerOptions: options };
}

/** An unsupported temperature is not an error: Anthropic with thinking on drops it and warns. */
function temperatureFor(temperature: number | undefined): { temperature?: number } {
  return temperature === undefined ? {} : { temperature };
}

/** A schema mismatch here is a completed, billed call, not an auth or transport failure, so retrying is reasonable. */
export function parseAnswerAsText(text: string, schema: z.ZodTypeAny, vendor: string, modelId: string): unknown {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error(`${vendor}/${modelId} answered outside the requested schema`, { cause: err });
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`${vendor}/${modelId} answered outside the requested schema`, { cause: parsed.error });
  }
  return parsed.data;
}

/**
 * The schema is appended to the prompt, never prepended: prefix caches key on leading bytes.
 * Use `z.toJSONSchema`: `.describe()` text becomes each field's stated purpose.
 */
export function schemaFooter<T>(schema: z.ZodType<T>): string {
  return (
    "\n\nAnswer with JSON conforming to this schema, and nothing else:\n" +
    JSON.stringify(z.toJSONSchema(schema))
  );
}

/** Stamps the wall clock here rather than at each call site, so a new one cannot forget it. */
function timed(usage: LlmUsage, startedAt: number): LlmUsage {
  return { ...usage, latencyMs: Date.now() - startedAt };
}

/** Cached tokens are already part of `inputTokens` and reasoning tokens part of `outputTokens`; never add them again. */
export function usageOf(
  provider: string,
  requestedModel: string,
  usage: LanguageModelUsage | undefined,
  modelIdFromResult?: string
): LlmUsage {
  const cached = usage?.inputTokenDetails?.cacheReadTokens;
  const reasoning = usage?.outputTokenDetails?.reasoningTokens;
  return {
    provider,
    model: modelIdFromResult ?? requestedModel,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
  };
}

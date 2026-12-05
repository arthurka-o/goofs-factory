import { z } from "zod";
import { generateObject, generateText, type LanguageModel, type LanguageModelUsage } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenAI } from "@ai-sdk/openai";
import { LlmNotConfiguredError, type GenerateObjectOptions, type GenerateTextOptions, type LlmProvider, type LlmUsage, type LlmVendor, type ProviderOptions, type ReasoningEffort } from "./types";

/**
 * The only file allowed to import a vendor AI SDK package. Every vendor here is reached through the
 * same `ai` call shape, so a file each would be the same lines four times over; a vendor that does
 * not fit `ai` gets its own file and this comment stops applying.
 */
type VendorName = "anthropic" | "openai" | "deepseek" | "minimax";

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
  /**
   * Whether this vendor's SDK puts the JSON schema *in front of* the system prompt, because the
   * vendor has no constrained decoding and is driven in plain JSON mode. True means "ask for JSON
   * without a schema and put the schema at the end of the prompt ourselves": a prefix cache keys on
   * leading bytes, so a schema first gives every call shape its own cache entry. Measured on a cold
   * generation: 0 cached tokens with the schema leading, 8,064 with it at the tail.
   */
  schemaLeadsTheRequest?: boolean;
  /** Effort to use instead of the caller's where thinking breaks a parseable answer. */
  jsonSafeReasoning?: ReasoningEffort;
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
   * `@ai-sdk/deepseek` rather than OpenAI-compat, because it knows where the compatibility stops: it
   * declines to send `response_format: json_schema`, which DeepSeek does not honour, and it reads
   * `prompt_cache_hit_tokens`, which the OpenAI mapping would drop from our usage rows.
   * `deepseek-chat` is an alias that billed as `deepseek-v4-flash`, which is why `usageOf` records
   * the model the response names rather than the one asked for.
   */
  deepseek: {
    apiKeyEnv: "DEEPSEEK_API_KEY",
    defaultModel: "deepseek-chat",
    createModel: (apiKey, modelId) => createDeepSeek({ apiKey })(modelId),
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
   * Reached through the Anthropic surface, which the vendor marks "Recommended" and which matches the
   * model (interleaved thinking, tool use first). Thinking is off by default there, so an unset
   * effort means none. `MiniMax-M3` answers structured output as plain *text* even though tools are
   * supported, and its adaptive thinking burns the output budget: `"none"` is the only effort that
   * leaves a parseable answer.
   */
  minimax: {
    apiKeyEnv: "MINIMAX_API_KEY",
    defaultModel: "MiniMax-M3",
    createModel: (apiKey, modelId) =>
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
};

export function createAnthropicProvider(model?: string): LlmProvider {
  return createVendor("anthropic", model);
}

export function createOpenAiProvider(model?: string): LlmProvider {
  return createVendor("openai", model);
}

export function createDeepSeekProvider(model?: string): LlmProvider {
  return createVendor("deepseek", model);
}

export function createMinimaxProvider(model?: string): LlmProvider {
  return createVendor("minimax", model);
}

/** The same registration, as the harness's model port needs it. */
export function createLlmVendor(vendor: VendorName, override?: string): LlmProvider & LlmVendor {
  return createVendor(vendor, override);
}

/**
 * One registration, both faces: what a *running goof* is handed, and what the harness's model port
 * drives. The two interfaces share `name`, `model` and `real` precisely because they describe one
 * vendor; keeping them apart here would mean building the same model twice.
 */
function createVendor(vendor: VendorName, override?: string): LlmProvider & LlmVendor {
  const spec = VENDORS[vendor];
  const apiKey = process.env[spec.apiKeyEnv];
  if (!apiKey) throw new LlmNotConfiguredError(`${spec.apiKeyEnv} is not set`);
  /**
   * `LLM_MODEL` is vendor-blind, deliberately: one deployment generates with one provider. The cost
   * is that a leftover value from another vendor is rejected at the first call — loudly, and naming
   * the model. `override` is a *role* asking for another model of the same vendor, so it wins.
   */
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

/**
 * Spread into a call, so "asked for nothing" leaves `temperature` absent rather than an explicit
 * `undefined` — the vendor's own default is the answer to a control nobody set.
 *
 * A vendor that cannot honour it is not an error here: Anthropic with thinking on drops the
 * temperature and says so in a warning, which is the vendor's business, not ours.
 */
function temperatureFor(temperature: number | undefined): { temperature?: number } {
  return temperature === undefined ? {} : { temperature };
}

/**
 * Parse a text answer as JSON and validate it against a zod schema, for the vendors that answer in
 * text rather than through constrained decoding. Throws when it is not JSON or does not fit — which
 * is a completed, billed call, unlike an auth or transport failure, so retrying it is reasonable.
 */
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
 * The schema, in words, at the very end of the prompt: appended, never prepended, so everything
 * before it is what two calls can share and a prefix cache can hit. `z.toJSONSchema` rather than a
 * hand-written description, because each field's `.describe()` is what tells the model what the
 * field is for, and it survives the conversion.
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

/**
 * The SDK's per-call usage, in our shape. The cached count is part of `inputTokens` and the reasoning
 * count part of `outputTokens`, so both are carried across as-is and never added in. Zeroes rather
 * than undefined when a vendor reports nothing: a row of zeroes is visibly wrong in a way a missing
 * row is not.
 */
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

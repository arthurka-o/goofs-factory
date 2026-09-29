import { z } from "zod";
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
  type AgentVendorView,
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

type VendorName = "anthropic" | "openai" | "deepseek" | "minimax";

/**
 * `providerOptions` passed to the SDK: vendor namespaced object of vendor-specific options.
 * Imported from `./types` rather than redeclared — this file and the v2 agent in
 * `@goofs/codegen` both consume the same shape, and one copy is the way to keep them
 * in sync.
 */
import type { ProviderOptions } from "./types";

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
  /**
   * Whether this vendor's SDK puts the JSON schema *in front of* the system prompt.
   *
   * A vendor with no constrained decoding is driven in plain JSON mode instead, and
   * `@ai-sdk/deepseek` implements that by pushing `"Return JSON that conforms to the following
   * schema: …"` as the **first** system message, ahead of the caller's. That is fine for
   * correctness and expensive for caching: a prefix cache keys on leading bytes, so the request
   * begins with whatever schema this particular call wants, and **every call shape gets its own
   * cache entry**. Triage, drafting, the tests call and a generation round share nothing,
   * although ~16k of contract in the system prompt is identical across the last two.
   *
   * Set here means "ask for JSON without a schema, and put the schema at the end of the prompt
   * ourselves" — see `generateObject`. Left unset for vendors that constrain decoding to the
   * schema, where the schema is not in the messages at all and there is nothing to move.
   */
  schemaLeadsTheRequest?: boolean;
  /**
   * Override the caller's reasoning effort on JSON-text-path calls (those with
   * `schemaLeadsTheRequest`), when the caller's value would burn the output budget on
   * thinking and break parseable JSON. Set to `"none"` on MiniMax (and any future
   * vendor with the same problem); left unset for vendors whose thinking is JSON-safe.
   *
   * Lives on `VendorSpec` so the rule is at vendor-registration time, not duplicated as
   * `provider.name === "minimax"` branches in every consumer (`agent.ts`,
   * `tests.ts:defaultTestsReasoning`, and any future caller of the JSON-text path).
   */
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
    schemaLeadsTheRequest: true,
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
  /**
   * MiniMax documents two SDK surfaces; this uses the Anthropic one — the vendor marks it
   * "Recommended", which matches the model's design (interleaved thinking, tool-use-first).
   * Reached through `@ai-sdk/anthropic` with a `baseURL` override. The model id on the wire
   * is `MiniMax-M3`; the namespace prefix that appears in some surfaces (`minimax/MiniMax-M3`)
   * is a routing hint, not the id the API expects.
   *
   * Two properties of this surface make it the better default than the OpenAI-compat one:
   *
   * - **Structured output goes via Anthropic's tool use**, so `generateObject` constrains
   *   decoding without a `response_format` round-trip. `schemaLeadsTheRequest` is left
   *   unset — the SDK does the right thing here, the way it does for Anthropic proper.
   * - **Thinking is off by default on this surface** (opposite of the OpenAI-compat one),
   *   which is the cleaner mapping for our `ReasoningEffort`: an unset effort means "no
   *   thinking", and any non-`none` effort means "thinking on". `reasoningOptions` is
   *   spelled with the vendor's own `thinking.type` (`adaptive` / `disabled`); the SDK
   *   forwards `providerOptions.anthropic.thinking` untouched, so MiniMax-specific values
   *   pass through.
   */
  minimax: {
    apiKeyEnv: "MINIMAX_API_KEY",
    defaultModel: "MiniMax-M3",
    createModel: (apiKey, modelId) =>
      createAnthropic({
        apiKey,
        baseURL: "https://api.minimax.io/anthropic/v1",
        // `name` is what the AI SDK stamps on warnings and telemetry — the default would be
        // `anthropic.messages`, which reads as if MiniMax were Anthropic. The vendor is its own
        // thing; the name should say so.
        name: "minimax.messages",
      })(modelId),
    reasoningOptions: (effort): ProviderOptions =>
      effort === "none"
        ? { anthropic: { thinking: { type: "disabled" } } }
        : { anthropic: { thinking: { type: "adaptive" } } },
    /**
     * The Anthropic surface documents `tools` as fully supported, but in practice `MiniMax-M3`
     * returns JSON as plain `text` content rather than as a `tool_use` block — same shape of
     * mismatch DeepSeek had on its OpenAI-compat path. The same fix applies: ask for JSON
     * without a tool, put the schema at the tail of the prompt, validate the answer here.
     *
     * `generateObject` for Anthropic always sends a `tools` payload when a schema is set, and
     * with `output: "no-schema"` it sends `responseFormat: { type: "json", schema: undefined }`
     * — which the Anthropic provider flags as unsupported (every call, ~no value). The path
     * `generateObject` actually exercises here is the same shape either way, so the cleanest
     * fix is to skip it: call `generateText` with the schema in the prompt footer and parse the
     * answer here. Same `LlmAnswerUnusableError` contract, same usage reporting, no warning.
     */
    schemaLeadsTheRequest: true,
    // MiniMax on the JSON-text path burns the output budget on adaptive thinking and
    // answers with text that isn't JSON — `"none"` is the only setting that produces
    // parseable answers. Encoded here once, read by `agent.ts` and `tests.ts`.
    jsonSafeReasoning: "none",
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

export function createMinimaxProvider(model?: string): LlmProvider {
  return createVendorProvider("minimax", model);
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

  const agentView: AgentVendorView = {
    vendorName: vendor,
    modelId,
    schemaLeadsTheRequest: spec.schemaLeadsTheRequest === true,
    ...(spec.jsonSafeReasoning === undefined
      ? {}
      : { reasoningDefault: spec.jsonSafeReasoning }),
    reasoningOptions: (effort) => reasoningFor(spec, effort).providerOptions,
  };

  return {
    name: vendor,
    real: true,
    model: modelId,
    agentModel: model,
    agentView,

    async generateText(opts: GenerateTextOptions): Promise<LlmCompletion> {
      const started = Date.now();
      const result = await aiGenerateText({
        model,
        system: opts.system,
        prompt: opts.prompt,
        maxOutputTokens: opts.maxOutputTokens ?? 4096,
        ...reasoningFor(spec, opts.reasoning),
      });
      return {
        text: result.text,
        usage: timed(usageOf(vendor, modelId, result.usage, result.response.modelId), started),
      };
    },

    /**
     * Not every vendor enforces the schema the same way, and the difference is visible to
     * callers. Anthropic and OpenAI constrain decoding to the schema itself; DeepSeek and
     * MiniMax (on its Anthropic-compat surface) return JSON as plain text and need the answer
     * validated here. Nothing is retried at this layer — retry and repair are platform policy,
     * per this package's contract — but a caller that treats a schema violation as impossible
     * is wrong on a `schemaLeadsTheRequest` vendor.
     *
     * **Where the schema is stated is a cost decision**, which is why this branches. See
     * `VendorSpec.schemaLeadsTheRequest`: left to the SDK, a schema-less vendor gets the schema
     * as the first system message, and the request's leading bytes — the only thing a prefix
     * cache keys on — become this call's schema rather than the caller's prompt. Putting the
     * schema at the tail of the prompt ourselves leaves the caller's system prompt at the
     * front, where two calls that share one can share its cache.
     *
     * Measured on a cold generation, which is the case that matters: a tests call and the
     * generation round behind it carry the same ~16k system prompt and used to pay for it
     * twice. Cache-miss input is 30x a hit and is roughly two thirds of a cold generation's
     * bill, output being the other third — the reverse of the warm case everything else here
     * was reasoned about.
     *
     * **Why `aiGenerateText` rather than `aiGenerateObject({ output: "no-schema" })`** on the
     * `schemaLeadsTheRequest` path: the SDK still passes
     * `responseFormat: { type: "json", schema: undefined }` to the Anthropic provider, which
     * flags it as unsupported on every call — pure noise, no information. The two paths do
     * the same work end to end (call → parse text → validate schema → return); `generateText`
     * skips the SDK's `responseFormat` machinery and saves the warning.
     *
     * **v2 (`opts.tools` non-empty)**: the call routes through `aiGenerateText({ tools,
     * stopWhen, output })` and the agent loop runs. Today this branch is wired but the SDK
     * translation is in `agent.ts`; the v1 dispatch (no tools → one-shot) is unchanged.
     */
    async generateObject<T>(
      opts: GenerateObjectOptions<T>
    ): Promise<LlmObjectCompletion<T>> {
      if (opts.tools && opts.tools.length > 0) {
        return generateObjectViaAgent(vendor, modelId, opts);
      }
      if (spec.schemaLeadsTheRequest) {
        return generateObjectAsText(vendor, modelId, opts, model, spec);
      }
      return generateObjectViaSchema(vendor, modelId, opts, model, spec);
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

/**
 * Parse a model's text answer as JSON and validate it against a zod schema, throwing
 * `LlmAnswerUnusableError` on either failure with the same message and shape callers see
 * from the SDK's structured-output path.
 *
 * Shared by the v1 text path (`generateObjectAsText` below) and the v2 agent loop
 * (`@goofs/codegen`'s `runAgent`, on the `Output.json()` branch). The duplication was a
 * bug-in-waiting — two error messages, two `cause` shapes, two ways to drift; this is
 * the single place a malformed JSON answer becomes `LlmAnswerUnusableError`.
 *
 * Plain `JSON.parse` rather than `@ai-sdk/provider-utils`' `safeParseJSON`: the schema footer
 * asks for "JSON conforming to this schema, and nothing else", and `@ai-sdk/provider-utils`
 * is in the tree only transitively — see the `ProviderOptions` comment for why we don't take
 * a direct dependency on a sub-package for one helper.
 */
export function parseAnswerAsText(
  text: string,
  schema: z.ZodTypeAny,
  vendor: string,
  modelId: string,
  usage: LlmUsage | undefined
): unknown {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch (err) {
    throw new LlmAnswerUnusableError(
      `${vendor}/${modelId} answered outside the requested schema`,
      { cause: err, text, usage }
    );
  }

  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new LlmAnswerUnusableError(
      `${vendor}/${modelId} answered outside the requested schema`,
      { cause: parsed.error, text, usage }
    );
  }

  return parsed.data;
}

/**
 * Structured output via `generateText` + manual parse, for vendors that return JSON as plain
 * text rather than via tool calls or `responseFormat`. Schema goes at the tail of the prompt;
 * the answer is parsed here and validated against the zod schema via `parseAnswerAsText`.
 * Any failure — malformed JSON, valid JSON that doesn't match the schema — surfaces as
 * `LlmAnswerUnusableError` carrying the usage, same as the SDK path would for an
 * `AI_NoObjectGeneratedError`.
 */
async function generateObjectAsText<T>(
  vendor: string,
  modelId: string,
  opts: GenerateObjectOptions<T>,
  model: LanguageModel,
  spec: VendorSpec
): Promise<LlmObjectCompletion<T>> {
  const started = Date.now();
  const result = await aiGenerateText({
    model,
    system: opts.system,
    prompt: opts.prompt + schemaFooter(opts.schema),
    ...reasoningFor(spec, opts.reasoning),
    maxOutputTokens: opts.maxOutputTokens,
  });

  const usage = timed(
    usageOf(vendor, modelId, result.usage, result.response.modelId),
    started
  );
  const object = parseAnswerAsText(result.text, opts.schema, vendor, modelId, usage) as T;

  return { object, usage };
}

/**
 * Structured output via the SDK's `generateObject`, for vendors that constrain decoding to
 * the schema themselves (Anthropic, OpenAI). The SDK enforces the schema; on failure it
 * throws `AI_NoObjectGeneratedError`, which this function catches and re-throws as
 * `LlmAnswerUnusableError` so callers see one error type across vendors.
 *
 * `reasoningFor` is passed the full `spec` so vendor-specific reasoning options apply; on
 * the text path above, reasoning is a no-op because the spec has already been consulted
 * upstream — see the `generateObject` dispatcher.
 */
async function generateObjectViaSchema<T>(
  vendor: string,
  modelId: string,
  opts: GenerateObjectOptions<T>,
  model: LanguageModel,
  spec: VendorSpec
): Promise<LlmObjectCompletion<T>> {
  const started = Date.now();
  try {
    const result = await aiGenerateObject({
      model,
      system: opts.system,
      schema: opts.schema,
      prompt: opts.prompt,
      ...reasoningFor(spec, opts.reasoning),
      maxOutputTokens: opts.maxOutputTokens,
    });
    return {
      object: result.object as T,
      usage: timed(usageOf(vendor, modelId, result.usage, result.response.modelId), started),
    };
  } catch (err) {
    if (err instanceof LlmAnswerUnusableError) throw err;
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
            : timed(
                usageOf(vendor, modelId, err.usage, err.response.modelId),
                started
              ),
      }
    );
  }
}

/**
 * v2-only. Drives the agent loop via `aiGenerateText({ tools, stopWhen, output })` and
 * returns the structured answer.
 *
 * **Routing note.** The v2 codegen path goes through `@goofs/codegen`'s `runAgent` rather
 * than through this method: `LlmProvider.generateObject` is a v1 one-shot signature and the
 * agent path needs lifecycle hooks (`onToolEvent`) that do not belong on the v1 surface.
 * The `if (opts.tools)` branch above is kept as a guard against accidental v1 callers
 * passing tools (none do today) so the mistake is loud rather than silent.
 *
 * **Vendor split** (the Open Question in `docs/The Generation Prompt.md`):
 * `Output.object({ schema })` for Anthropic and OpenAI; `Output.json()` (text + footer +
 * manual parse) for DeepSeek and MiniMax. The latter is exactly the path `vendor.ts:165-178`
 * documents as broken on MiniMax for tool-use-based structured output, and the v2 wiring has
 * to keep the same vendor split the v1 path uses — `spec.schemaLeadsTheRequest` is the lever.
 */
async function generateObjectViaAgent<T>(
  vendor: string,
  modelId: string,
  opts: GenerateObjectOptions<T>
): Promise<LlmObjectCompletion<T>> {
  throw new Error(
    `${vendor}/${modelId}: v2 (tool-using) calls must go through @goofs/codegen's runAgent,` +
      ` not LlmProvider.generateObject. The agent reads provider.agentModel + provider.agentView` +
      ` and drives the SDK directly.`
  );
}

/**
 * The schema, in words, at the very end of the prompt.
 *
 * **Appended, never prepended**, for the reason the whole branch exists: everything before this
 * point is what two calls can share, and a schema inserted earlier would push each call's own
 * bytes in front of the bytes they have in common. Same rule as the retry correction in
 * `@goofs/codegen`'s `retry.ts`, for the same reason.
 *
 * `z.toJSONSchema` rather than a hand-written description: the `.describe()` text on each field
 * is what actually tells the model what a field is for, and it survives the conversion.
 */
export function schemaFooter<T>(schema: z.ZodType<T>): string {
  return (
    "\n\nAnswer with JSON conforming to this schema, and nothing else:\n" +
    JSON.stringify(z.toJSONSchema(schema))
  );
}

/**
 * Translate the SDK's per-call usage shape into our {@link LlmUsage}.
 *
 * Exported (rather than kept private) so the v2 agent in `@goofs/codegen` can use it
 * without duplicating the field-mapping. The two callsites disagree on whether they pass
 * the model id from the response (v1 has it; v2 calls `aiGenerateText` directly and reads
 * `result.response.modelId` the same way) — `modelIdFromResult` resolves it.
 */
/**
 * Stamps the wall clock onto a usage row.
 *
 * Here rather than at the call sites for the ordinary reason — it is one place, so a new call
 * site cannot forget it — and at the *call sites* specifically rather than in `usageOf`,
 * because `usageOf` is also handed a vendor's numbers on an error path, where the call did
 * happen and did take time.
 *
 * Spread onto a copy rather than mutated: `usageOf` returns a fresh object today, but a shared
 * one from a retry would then be stamped twice.
 */
function timed(usage: LlmUsage, startedAt: number): LlmUsage {
  return { ...usage, latencyMs: Date.now() - startedAt };
}

export function usageOf(
  provider: string,
  requestedModel: string,
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    inputTokenDetails?: { cacheReadTokens?: number };
    outputTokenDetails?: { reasoningTokens?: number };
  } | undefined,
  modelIdFromResult?: string
): LlmUsage {
  if (usage === undefined) {
    return {
      provider,
      model: modelIdFromResult ?? requestedModel,
      inputTokens: 0,
      outputTokens: 0,
    };
  }
  // `cacheReadTokens` is part of `inputTokens`, not extra to it, so it is carried across
  // as-is and never added in. Left undefined when the vendor said nothing — see `LlmUsage`.
  const cached = usage.inputTokenDetails?.cacheReadTokens;
  const reasoning = usage.outputTokenDetails?.reasoningTokens;
  return {
    provider,
    model: modelIdFromResult ?? requestedModel,
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
  };
}

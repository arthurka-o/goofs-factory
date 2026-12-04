import type { z } from "zod";
import type { LanguageModel } from "ai";

/**
 * Recursive shape matching what the AI SDK accepts as `providerOptions` (its
 * `SharedV4ProviderOptions` → `JSONObject` → `JSONValue`). Mirrors the SDK's own type.
 *
 * Exported so `vendor.ts` and any future caller (the v2 agent in `@goofs/codegen`) speak
 * the same vocabulary, and so a type change here is one edit rather than two that have to
 * stay in sync by comment.
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * `providerOptions` passed to `aiGenerateText` / `aiGenerateObject`. Top-level keys are
 * vendor namespaces (`anthropic`, `deepseek`, etc.); values are vendor-specific option
 * bags, each a recursive JSON object.
 */
export type ProviderOptions = Record<string, Record<string, JsonValue>>;

/**
 * The shape `@goofs/codegen`'s `agent.ts` needs from a provider, exposed here so the agent
 * can drive the SDK directly without going through `LlmProvider.generateObject`.
 *
 * Lives in `@goofs/llm` because the vendor-specific bits (`schemaLeadsTheRequest`,
 * `reasoningOptions`) are the same data the v1 dispatcher reads; exposing them here means
 * the agent and the dispatcher never disagree on what a vendor wants.
 */
export interface AgentVendorView {
  /** What the dispatcher calls this vendor. Matches `LlmProvider.name`. */
  readonly vendorName: string;
  /** What model the vendor is currently configured to answer with. */
  readonly modelId: string;
  /** Whether this vendor wants the schema at the tail of the prompt rather than at decode time. */
  readonly schemaLeadsTheRequest: boolean;
  /**
   * Default reasoning effort for this vendor on JSON-text-path calls, when the caller
   * did not specify one. Undefined means "use the caller's setting" (the v1 default of
   * `"high"` on tests, `"high"` on bundles, etc.). Set to `"none"` on vendors whose
   * thinking mode consumes the output budget and breaks parseable JSON — MiniMax today;
   * the next such vendor just sets this field, instead of adding a `provider.name ===`
   * branch in every caller.
   */
  readonly reasoningDefault?: ReasoningEffort;
  /** Translate `ReasoningEffort` into this vendor's `providerOptions` entry. */
  readonly reasoningOptions: (effort: ReasoningEffort) => ProviderOptions | undefined;
}

/**
 * The LLM provider contract.
 *
 * A provider turns a prompt into text, or into an object matching a schema, and reports what
 * the call cost. It does not decide what to prompt, retry, repair, or meter — those are
 * platform policy and live above this package, identical whichever vendor answers. Keeping
 * the surface this narrow is what makes a second vendor a small file rather than a parallel
 * implementation of everything that calls a model.
 *
 * Deliberately the same shape as `TtsProvider`: a narrow interface, one implementation per
 * vendor, plus a credential-free stand-in that ships as product rather than as a test hack.
 */
export interface LlmProvider {
  readonly name: string;
  /**
   * Whether a real vendor model answers, as opposed to a canned stand-in.
   *
   * The exact counterpart of `TtsProvider.audible`, and it exists for the same reason: a
   * missing key degrades to the fixture at resolve time, and without this the panel would
   * cheerfully report that generation is working while it hands back scripted text. A
   * property of the *resolved* provider, never of what the operator asked for.
   */
  readonly real: boolean;
  /** The model that will answer, for display and for the usage rows' SKU. */
  readonly model: string;

  generateText(opts: GenerateTextOptions): Promise<LlmCompletion>;
  generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>>;

  /**
   * The SDK-native model the agent loop calls. Optional because the fixture provider does
   * not stand up a real vendor model; v2 callers that receive a fixture get a clear error
   * rather than a silent no-op. Same lifetime as the provider itself.
   */
  readonly agentModel?: LanguageModel;
  /**
   * Vendor flags the agent needs (`schemaLeadsTheRequest`, `reasoningOptions`). Optional
   * on the same terms as `agentModel`; the fixture provider leaves it unset.
   */
  readonly agentView?: AgentVendorView;
}

/**
 * How hard the model should think before answering, where the vendor offers the choice.
 *
 * Named for the *effect* rather than for any vendor's parameter, because this crosses the
 * boundary into `@goofs/codegen`, which may not speak a vendor's vocabulary. Each vendor's
 * spelling of it stays behind `vendor.ts`, and a vendor with no such control ignores it.
 *
 * `"none"` is not a micro-optimisation. Measured on `deepseek-v4-pro`, which thinks by default
 * at high effort: a triage verdict came back 326 thinking tokens to 50 of answer, and a
 * six-sentence draft 1,571 to 223 — **~88% of the output bill, on the one side of a call that
 * is never cached and is priced highest.** Whether the judgment survives losing it is a
 * separate question from what it costs, and is what the probes are for.
 */
export type ReasoningEffort = "none" | "low" | "high";

export interface GenerateTextOptions {
  system?: string;
  prompt: string;
  maxOutputTokens?: number;
  /** See `ReasoningEffort`. Unset leaves the vendor's default, which may be to think. */
  reasoning?: ReasoningEffort;
}

export interface GenerateObjectOptions<T> {
  system?: string;
  prompt: string;
  schema: z.ZodType<T>;
  /**
   * A ceiling on the answer, in tokens. Unset means the vendor's own default.
   *
   * Worth setting on anything expensive, because output is the side of a call that is never
   * cached and is priced above input — a generation round's real bill is almost entirely
   * here. Worth setting *generously*: a truncated answer is not a shorter answer, it is
   * unparseable JSON and a wasted round, so this is a bound on the pathological case rather
   * than a budget to aim at.
   */
  maxOutputTokens?: number;
  /** See `ReasoningEffort`. Unset leaves the vendor's default, which may be to think. */
  reasoning?: ReasoningEffort;
  /**
   * v2-only. Tools the model can call during the loop. Empty (the v1 default) skips the
   * loop entirely and behaves like a one-shot `generateObject` — the existing contract.
   *
   * The shape is deliberately ours rather than the `ai` SDK's `tool()` record: a caller
   * above `@goofs/llm` does not import a vendor SDK, and the translation lives in
   * `vendor.ts` where the rest of the SDK-shape boundary already is.
   *
   * Note: this option is now a tripwire rather than a dispatcher arm. `vendor.ts`
   * throws when it is set (the v2 path runs through `@goofs/codegen`'s `runAgent`,
   * which reads `provider.agentModel` + `provider.agentView` directly). Kept on the
   * type so a caller that hands the v1 contract a `tools` argument gets a loud error
   * rather than a silent v1 one-shot.
   */
  tools?: ReadonlyArray<{
    name: string;
    description: string;
    inputSchema: z.ZodTypeAny;
    execute: (args: unknown) => Promise<string> | string;
  }>;
}

/**
 * What the call actually cost, as the vendor counted it.
 *
 * Reported rather than estimated, because the two disagree in ways that matter: a character
 * count taken from the prompt misses the system prompt, misses the completion entirely, and
 * is not what anyone bills on. `model` is the model that *answered* — which is not always the
 * one asked for, since a provider may resolve an alias — and it is the field the rate hangs
 * off, so a usage record without it is unpriceable.
 *
 * `provider` is a plain string rather than a union of vendor names, matching `VoiceBinding`
 * and `MeteredUsage`: this value is written to a row that outlives the code, and a closed
 * union here would mean a schema change every time a vendor is added.
 */
export interface LlmUsage {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /**
   * How much of `inputTokens` the vendor served from its prefix cache — a *subset* of that
   * number, not an addition to it.
   *
   * Here because a cached input token is billed at a fraction of a fresh one (DeepSeek's is a
   * tenth), and codegen is built to hit that cache: `buildSystemPrompt` is byte-identical
   * across every repair round and every generation, so ~16k of a round's ~17k input should be
   * a hit. Without this field every row prices that at full rate and the whole pipeline looks
   * an order of magnitude more expensive on its input side than it is — which is an argument
   * for trimming the prompt that would be answering the wrong question.
   *
   * Optional because only some vendors report it, and absent is not zero: a missing field
   * means "this vendor did not say", a zero means "nothing was cached". Anything pricing this
   * has to keep those apart or it will invent a discount that was never given.
   */
  cachedInputTokens?: number;
  /**
   * The thinking half of `outputTokens` — a *subset*, like `cachedInputTokens` is of the input
   * side, and never an addition.
   *
   * Here because output is where a generation's money actually is: it is never cached, and on
   * `deepseek-v4-pro` it prices at 3x cache-miss input and 90x a cache hit. DeepSeek V4 has
   * thinking **on by default at `high` effort**, and bills the chain of thought inside
   * `completion_tokens` — so a call answering with four sentences can be charged for thousands
   * of tokens, and nothing in a usage row would say why.
   *
   * Splitting it out is what makes "should this call think?" answerable per call site rather
   * than per opinion. Optional on the same terms as the cached field: absent means the vendor
   * did not report, which is not zero.
   */
  reasoningTokens?: number;
  /**
   * Wall-clock ms from issuing the call to the last byte of it.
   *
   * **Not a cost field — it is here because cost and time are different functions, and
   * optimising one can be a regression in the other.** Measuring a 73.7-second generation meant
   * reconstructing this from the gaps between `generation_events` rows, because the column
   * existed, the log interface had the field, the insert wrote it, and no call site ever passed
   * it. Every row was null.
   *
   * It is what showed that two-thirds of that wall clock was `submit_answer` — the model
   * emitting whole files as tool-call arguments — which is not where the token count pointed.
   * Deriving latency from timestamps is possible and lossy; measuring it because it costs a
   * `Date.now()` pair is better.
   *
   * Stamped by the provider where the call is actually made, rather than by each of the nine
   * call sites that log a usage row, so a new call site cannot forget it. Optional on the same
   * terms as the other vendor-reported fields: absent means nobody timed it, which is not zero.
   */
  latencyMs?: number;
}

/**
 * Adds up what several calls cost, for a caller that made more than one and owes the total.
 *
 * Here rather than at a call site because the invariant is this type's: `cachedInputTokens` and
 * `reasoningTokens` are *subsets* of the input and output counts, so they have to be summed
 * alongside the numbers they are part of or the total stops adding up. Absent stays absent — if
 * no call reported one, the total did not learn it, and a zero would claim otherwise.
 *
 * `latencyMs` is **summed, not averaged**, and that is the honest reading of a set of calls
 * that happened in sequence: the streamer waited for all of them. A mean would report a
 * generation as fast because one call was fast.
 *
 * `provider` and `model` come from the first call. Mixing vendors in one total is not something
 * this can represent, and nothing does it: a retry goes back to the same model.
 */
export function addUsage(base: LlmUsage, extra: LlmUsage[]): LlmUsage {
  if (extra.length === 0) return base;
  const all = [base, ...extra];
  const sum = (pick: (u: LlmUsage) => number | undefined): number | undefined =>
    all.some((u) => pick(u) !== undefined)
      ? all.reduce((total, u) => total + (pick(u) ?? 0), 0)
      : undefined;
  const cached = sum((u) => u.cachedInputTokens);
  const reasoning = sum((u) => u.reasoningTokens);
  const latency = sum((u) => u.latencyMs);
  return {
    provider: base.provider,
    model: base.model,
    inputTokens: all.reduce((total, u) => total + u.inputTokens, 0),
    outputTokens: all.reduce((total, u) => total + u.outputTokens, 0),
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
    ...(latency === undefined ? {} : { latencyMs: latency }),
  };
}

/**
 * `"1,078 in / 2,414 out"`, with `" (912 cached)"` appended when the vendor reported a prefix
 * hit and nothing appended when it did not.
 *
 * Lives here so the four probes print the same thing. They are how every cost figure in
 * every cost figure was measured, and a number that means something different in each script
 * is worse than no number: the cached figure in particular is a *subset* of the input one,
 * and the phrasing has to keep a reader from adding the two together.
 */
export function formatUsage(
  usage: Pick<LlmUsage, "inputTokens" | "outputTokens" | "cachedInputTokens" | "reasoningTokens">
): string {
  const notes: string[] = [];
  if (usage.cachedInputTokens !== undefined) {
    notes.push(`${usage.cachedInputTokens.toLocaleString()} cached`);
  }
  if (usage.reasoningTokens !== undefined) {
    notes.push(`${usage.reasoningTokens.toLocaleString()} thinking`);
  }
  const base = `${usage.inputTokens.toLocaleString()} in / ${usage.outputTokens.toLocaleString()} out`;
  return notes.length === 0 ? base : `${base} (${notes.join(", ")})`;
}

/**
 * The model answered, was billed for it, and the answer could not be used.
 *
 * Distinct from every other failure a call can have, and the distinction is what makes it
 * actionable: an auth failure, a network error or an exhausted balance produced no tokens and
 * cost nothing, whereas this is a *completed, billed* call whose output did not parse into the
 * requested schema. Retrying it is reasonable; retrying a 402 is not.
 *
 * Carries `usage` for exactly that reason. Without it the spend is invisible — the caller's
 * metering runs on the success path, so a throw that reaches it empty-handed is money the
 * ledger never sees. `usage` is still optional because the vendor is not obliged to report it
 * on a failure, and a guess would be worse than a gap.
 *
 * Declared here rather than letting the underlying SDK's error escape, because everything
 * above this package is written against `LlmProvider` alone and must not learn to catch a
 * particular vendor's error class. `text` is whatever partial answer came back, which is the
 * only evidence of *why* it was unusable.
 */
export class LlmAnswerUnusableError extends Error {
  readonly usage: LlmUsage | undefined;
  readonly text: string | undefined;

  constructor(message: string, options: { usage?: LlmUsage; text?: string; cause?: unknown }) {
    super(message, { cause: options.cause });
    this.name = "LlmAnswerUnusableError";
    this.usage = options.usage;
    this.text = options.text;
  }
}

export interface LlmCompletion {
  text: string;
  usage: LlmUsage;
}

export interface LlmObjectCompletion<T> {
  object: T;
  usage: LlmUsage;
}

/** Thrown at resolve time, so a missing key is a startup-shaped failure, not a mid-stream one. */
export class LlmNotConfiguredError extends Error {}

/**
 * A vendor as the harness's model port sees it: the SDK model itself, plus the few things about
 * a vendor that were measured rather than assumed. Separate from `LlmProvider`, which is what a
 * *running goof* is handed — the two have different consumers and different lifetimes, and one
 * vendor registration builds both.
 */
export interface LlmVendor {
  readonly name: string;
  readonly model: string;
  /** False for the credential-free fixture, which has no model to drive a tool loop with. */
  readonly real: boolean;
  readonly languageModel?: LanguageModel;
  /** This vendor's `providerOptions` for an effort, or undefined when it has no such control. */
  readonly reasoning: (effort: ReasoningEffort) => ProviderOptions | undefined;
  /** Overrides the caller's effort on calls whose thinking breaks a parseable answer. */
  readonly reasoningDefault?: ReasoningEffort;
  /** Whether a structured answer comes back in a tool call or as text. */
  readonly answer: "tool" | "json";
  /** The schema spelled out at the tail of the prompt, for the vendors that need it. */
  readonly schemaFooter?: (schema: z.ZodTypeAny) => string;
}

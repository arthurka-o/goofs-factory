import type { z } from "zod";
import type { generateText, LanguageModel } from "ai";

/** Derive `ProviderOptions` from `generateText`: `ai` does not re-export it and `@ai-sdk/provider-utils` is not a dependency. */
export type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;

/** Effort `none` is a cost lever, not a micro-optimisation: on `deepseek-v4-pro` a triage verdict spent 326 thinking tokens to 50 answer tokens, ~88% of the bill. */
export type ReasoningEffort = "none" | "low" | "high";

export interface GenerateTextOptions {
  system?: string;
  prompt: string;
  maxOutputTokens?: number;
  /** Unset leaves the vendor's default, which may be to think. */
  reasoning?: ReasoningEffort;
  /**
   * Vendor's own scale: lower is more repeatable, higher is looser.
   * Unset leaves the vendor's default, not one you chose.
   */
  temperature?: number;
}

export interface GenerateObjectOptions<T> {
  system?: string;
  prompt: string;
  schema: z.ZodType<T>;
  /** A ceiling on the answer, set generously: a truncated answer is unparseable JSON, not a short one. */
  maxOutputTokens?: number;
  reasoning?: ReasoningEffort;
  /** As on {@link GenerateTextOptions}: unset leaves the vendor's default. */
  temperature?: number;
}

/** What the call cost, as the vendor counted it — reported, not estimated, because that is what is billed. */
export interface LlmUsage {
  provider: string;
  /** The model that *answered*, which is not always the one asked for: a provider may resolve an alias. */
  model: string;
  inputTokens: number;
  outputTokens: number;
  /**
   * How much of `inputTokens` came from the prefix cache — a subset, never an addition, and worth
   * carrying because a hit is billed at a fraction of a miss. Absent means the vendor did not say.
   */
  cachedInputTokens?: number;
  /** The thinking half of `outputTokens`, also a subset: output is where a generation's money is. */
  reasoningTokens?: number;
  /** Wall-clock ms for the call. Not a cost field: cost and time are different functions. */
  latencyMs?: number;
}

/**
 * `"1,078 in / 2,414 out"`, with `" (912 cached)"` appended when the vendor reported a prefix hit.
 * The cached figure is a subset of the input one, so the phrasing keeps a reader from adding them.
 */
export function formatUsage(
  usage: Pick<LlmUsage, "inputTokens" | "outputTokens" | "cachedInputTokens" | "reasoningTokens">
): string {
  const notes: string[] = [];
  if (usage.cachedInputTokens !== undefined) notes.push(`${usage.cachedInputTokens.toLocaleString()} cached`);
  if (usage.reasoningTokens !== undefined) notes.push(`${usage.reasoningTokens.toLocaleString()} thinking`);
  const base = `${usage.inputTokens.toLocaleString()} in / ${usage.outputTokens.toLocaleString()} out`;
  return notes.length === 0 ? base : `${base} (${notes.join(", ")})`;
}

export interface LlmCompletion {
  text: string;
  usage: LlmUsage;
}

export interface LlmObjectCompletion<T> {
  object: T;
  usage: LlmUsage;
}

/** What a *running goof* is handed: a prompt in, text or a schema-shaped object out, plus the cost. */
export interface LlmProvider {
  readonly name: string;
  /**
   * Whether a real vendor answers, as opposed to the canned stand-in a missing key degrades to — a
   * property of the resolved provider, so the panel can say which rather than imply generation works.
   */
  readonly real: boolean;
  /** The model that will answer, for display and for the usage rows' SKU. */
  readonly model: string;

  generateText(opts: GenerateTextOptions): Promise<LlmCompletion>;
  generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>>;
}

/** Thrown at resolve time, so a missing key is a startup-shaped failure, not a mid-stream one. */
export class LlmNotConfiguredError extends Error {}

/** One vendor registration builds both this and `LlmProvider`; do not register the same vendor twice. */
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
  /**
   * Whether this vendor constrains a structured answer to the schema itself, or answers in text and
   * has to be told it. Only a call with no tools reads this: with tools the answer is `submit_answer`.
   */
  readonly answer: "tool" | "json";
  /** The schema spelled out at the tail of the prompt, for the vendors that need it. */
  readonly schemaFooter?: (schema: z.ZodTypeAny) => string;
}

import type { z } from "zod";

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
}

export interface GenerateTextOptions {
  system?: string;
  prompt: string;
  maxOutputTokens?: number;
}

export interface GenerateObjectOptions<T> {
  system?: string;
  prompt: string;
  schema: z.ZodType<T>;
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

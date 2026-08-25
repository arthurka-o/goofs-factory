import { LlmAnswerUnusableError, addUsage, type LlmUsage } from "@goofs/llm";

/**
 * Appended to a second attempt's prompt, never the first.
 *
 * Re-sending a byte-identical prompt is asking the same question and hoping, so the retry says
 * what went wrong. That is the whole of the available mitigation: DeepSeek documents JSON mode
 * as able to "occasionally return empty content", says the team is still working on it, and
 * recommends only prompt-tightening and bounded output. There is no strict-schema mode to turn
 * on — `json_object` is all it supports — so constrained decoding cannot make this impossible.
 *
 * **Appended, so it lands last.** The prompt's leading bytes are what the vendor's prefix cache
 * keys on, and most of a call's input is served from it; a correction inserted anywhere earlier
 * would invalidate that and make the retry pay full price on input as well as output.
 */
export const ANSWER_AGAIN =
  "\n\nYour previous answer could not be read as JSON. Reply with only the JSON object this" +
  " schema describes — no prose before or after it, no code fence, and nothing in a reasoning" +
  " field.";

export interface RetryOptions {
  /** Appended to the second attempt. Defaults to `ANSWER_AGAIN`. */
  correction?: string;
  /**
   * Called when an answer was unusable and is being asked for once more.
   *
   * Reported rather than silent because the retry costs real money and hides a vendor behaving
   * badly — a run that quietly pays twice looks identical to one that pays once.
   */
  onRetry?: (err: LlmAnswerUnusableError) => void;
}

/**
 * One immediate retry when the answer comes back unusable, and only one.
 *
 * Every model call the platform makes goes through this, because the failure it absorbs is not
 * about what was asked: the vendor completed the call, billed for it, and returned something
 * that would not parse. Observed on a triage verdict, on a drafted scenario set and on a
 * generation round, converging on the very next attempt each time.
 *
 * The same shape, and the same reasoning, as the retry `GoofContext.llm.generateObject` gives a
 * goof — the platform absorbing an off-shape answer rather than making its caller model it.
 *
 * Two failures is not a hiccup, and this stops there. What that means is the caller's business:
 * a generation round degrades into a recorded failed round, while a gate has nothing to degrade
 * into and fails the job.
 */
export async function withOneRetry<T>(
  call: (correction: string) => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  try {
    return await call("");
  } catch (err) {
    if (!(err instanceof LlmAnswerUnusableError)) throw err;
    options.onRetry?.(err);
    return await call(options.correction ?? ANSWER_AGAIN);
  }
}

/**
 * `withOneRetry` for a call that reports what it cost, folding a discarded answer's tokens into
 * the total.
 *
 * Separate from `withOneRetry` because forgetting this is how the retry quietly re-opens the
 * hole it was built beside: the first call was billed whether or not its answer was usable, and
 * a caller that meters only the successful one is losing money it will never see again.
 */
export async function withOneRetryMetered<T extends { usage: LlmUsage }>(
  call: (correction: string) => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const discarded: LlmUsage[] = [];
  const result = await withOneRetry(call, {
    ...options,
    onRetry: (err) => {
      if (err.usage) discarded.push(err.usage);
      options.onRetry?.(err);
    },
  });
  return discarded.length === 0
    ? result
    : { ...result, usage: addUsage(result.usage, discarded) };
}

import { z } from "zod";
import type { LlmProvider, LlmUsage, ReasoningEffort } from "@goofs/llm";
import type { Scenario } from "@goofs/types";
import { buildChangelogPrompt } from "./prompt";
import { withOneRetryMetered, type RetryOptions } from "./retry";

/**
 * The plain-language changelog for a revised version.
 *
 * Written from the scenario diff and the streamer's own feedback — never from a code diff,
 * which would read as "renamed `count` to `tally`" to someone who has never seen the code. It
 * is what a streamer still on an older version needs before deciding to move: what the goof
 * does differently, in the same stream terms the scenarios are in.
 *
 * Runs on the **cheap draft model with thinking off** (`resolveLlmProvider("draft")`,
 * `reasoning: "none"`): this is rephrasing, not reasoning. It is cheap enough — a few hundred
 * tokens — that it does not gate anything; a revision that produced a version but no changelog
 * still stored the version, and the panel just shows "no notes for this version".
 */
export const CHANGELOG_REASONING: ReasoningEffort = "none";

/** A short list of short lines. Flat and required, like every other schema in this package. */
const changelogSchema = z.object({
  lines: z
    .array(z.string())
    .describe("One to three plain sentences: what the goof does differently now."),
});

export const MAX_CHANGELOG_OUTPUT_TOKENS = 1_000;

/** The most lines a changelog is allowed to be. A longer one is a summary nobody reads. */
const MAX_CHANGELOG_LINES = 3;

export interface ChangelogOptions {
  provider: LlmProvider;
  previousScenarios: Scenario[];
  /** The approved sentences after the change. */
  scenarios: Scenario[];
  /** The streamer's feedback, verbatim. */
  feedback: string;
  /**
   * What the round that produced this version admitted it could not fully do —
   * `GenerationResult.caveats`. This is the one place that gap can still reach the streamer:
   * this call never sees the code, only scenario text and this list, so a version that fell
   * short of the amended scenario has no other route to an honest changelog.
   */
  caveats?: string[];
  reasoning?: ReasoningEffort;
  onRetry?: RetryOptions["onRetry"];
}

export interface WrittenChangelog {
  /** Trimmed, non-empty, at most three. Empty when the model returned nothing usable. */
  lines: string[];
  usage: LlmUsage;
}

export async function writeChangelog(options: ChangelogOptions): Promise<WrittenChangelog> {
  const { lines, usage } = await withOneRetryMetered(
    async (retryCorrection) => {
      const result = await options.provider.generateObject({
        // No system prompt: this call needs none of the contract surface — it is reading two
        // short lists and the streamer's sentence. Keeping it out also keeps this off the
        // rounds' prefix cache, which it would only pollute.
        prompt: buildChangelogPrompt(
          options.previousScenarios,
          options.scenarios,
          options.feedback,
          options.caveats ?? []
        ) + retryCorrection,
        schema: changelogSchema,
        maxOutputTokens: MAX_CHANGELOG_OUTPUT_TOKENS,
        reasoning: options.reasoning ?? CHANGELOG_REASONING,
      });
      return { lines: result.object.lines, usage: result.usage };
    },
    { onRetry: options.onRetry }
  );

  return {
    lines: lines
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(0, MAX_CHANGELOG_LINES),
    usage,
  };
}

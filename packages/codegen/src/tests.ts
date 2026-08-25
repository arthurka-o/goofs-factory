import { z } from "zod";
import { addUsage, type LlmProvider, type LlmUsage, type ReasoningEffort } from "@goofs/llm";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { stripFence } from "./generate";
import { buildSystemPrompt, buildTestsPrompt, type WorkedExample } from "./prompt";
import { withOneRetryMetered, type RetryOptions } from "./retry";

/**
 * The acceptance criteria, written before the code that has to satisfy them.
 *
 * `bundleSchema` used to carry `tests` as a sixth field beside `logic`, `state`, `controls`,
 * `capabilities` and `view` — one call, one answer, the implementation and its tests written in
 * the same breath. The flaw is the obvious one and it is not a small one: **a model that writes
 * tests alongside its implementation writes tests that pass its implementation.** A misread
 * sentence is misread identically in both files, the suite goes green, and every check the
 * pipeline has agrees with the misreading. The dynamic gate — the only one that can catch a goof
 * that does the wrong thing correctly — was grading its own work.
 *
 * So the tests get their own call, and it happens first, when there is no implementation for
 * them to agree with. What follows is fixed input: the bundle call receives this file and
 * answers with the five sources, the answer schema has no field to return it in, and a repair
 * round therefore *cannot* weaken a test it has been told is failing. That last part is the rule
 * the whole change rests on, and it is structural rather than an instruction, because an
 * instruction is exactly what a model under pressure from a failing test talks itself out of.
 *
 * What it costs is one extra call per generation, and **it is round-shaped rather than
 * gate-shaped** — measured, having been predicted wrong. The first real run through it wrote 48
 * lines of tests for 16.8k in / 3.7k out against a round's 17.0k in / 3.0k out: the same order
 * of magnitude as the call it precedes, not the tenth of one a triage verdict costs.
 *
 * **It does not share the rounds' prefix cache, and that turns out not to matter.** The system
 * prompt is byte-identical to theirs, but the vendor SDK puts DeepSeek into plain JSON mode by
 * injecting the schema as the *first* system message, ahead of ours — so a request's leading
 * bytes are its own schema, and a prefix cache keying on leading bytes gives every call shape
 * its own entry.
 *
 * That reads like a cost and is not one, which took two runs to establish. The first run
 * reported 0 cached on both calls and looked like proof; it was cold start, both schemas having
 * changed that morning. Run the same description again and **this call hits 99.96%** of its own
 * earlier prefix (16,768 of 16,775). Each shape warms its own entry and then reads it, so what
 * the split costs is one more cache entry and one cold miss after idle — not the contract paid
 * fresh every generation.
 *
 * So reusing `buildSystemPrompt` stands on the reason it should have stood on from the start: a
 * test is written against the same contract the code is, and that surface is derived from the
 * packages rather than transcribed. A second hand-maintained description of the platform is the
 * thing this package exists to not have.
 */

/**
 * One required string field, for the same reason `bundleSchema` is flat and required
 * throughout: optional fields and nesting are where OpenAI-compatible vendors stop being
 * compatible, and this call runs on every generation.
 */
const testsSchema = z.object({
  tests: z.string().describe(`The contents of ${BUNDLE_TEST}.`),
});

/**
 * The ceiling on a written test file.
 *
 * Between a gate's 8k and a bundle's 32k, because that is what this is: one file, but a real
 * one — the two hand-written bundles' tests are 80 and 120 lines, and a five-sentence goof's
 * will be longer. Generous on purpose, since a truncated answer is unparseable JSON and a dead
 * call rather than a cheaper one.
 */
export const MAX_TESTS_OUTPUT_TOKENS = 16_000;

/**
 * How hard this call thinks. **`high`, unmeasured, and deliberately the expensive choice.**
 *
 * The two gates went cheap on measurement — triage at `none`, drafting at `low` — and a
 * generation round stayed at `high` after measurement said cheaper rounds are worse rounds and
 * a worse round is another whole round. This call is on the round's side of that line rather
 * than the gate's: a gate answers once and is scored on the answer, while a bad test file is
 * scored by *every round after it*. Tests that over-constrain the implementation, or that
 * encode a misreading, cost the whole budget and produce nothing — and unlike a bad round,
 * nothing downstream can repair them, because nothing downstream is allowed to edit them.
 *
 * Nothing has measured this yet. Measure it the way the others were measured — a real
 * description at each setting, reading the file that comes back — before treating it as
 * settled; `generate-goof --reasoning` moves the rounds, not this.
 */
export const TESTS_REASONING: ReasoningEffort = "high";

export interface WriteTestsOptions {
  provider: LlmProvider;
  example: WorkedExample;
  description: string;
  /** What the streamer approved. Empty for the CLI path: the description is then all there is. */
  scenarios?: Scenario[];
  /** Overrides `TESTS_REASONING`. Exists so the effort can be measured rather than assumed. */
  reasoning?: ReasoningEffort;
  /** See `RetryOptions.onRetry`. The retry's cost is already folded into the returned usage. */
  onRetry?: RetryOptions["onRetry"];
}

export interface WrittenTests {
  /** The contents of `logic.test.ts`. */
  tests: string;
  /**
   * Approved sentences that did not come back as a case name, after being asked for twice.
   *
   * Reported rather than thrown, and rather than left to validation. See `writeTests`.
   */
  missing: Scenario[];
  usage: LlmUsage;
}

/**
 * Nothing came back to test the goof against.
 *
 * A generation with no acceptance criteria is the state this whole step exists to end, and
 * continuing into three rounds of a self-graded build would spend a streamer's money reaching
 * it by accident. Thrown before a round is spent, so the cost of the failure is one small call.
 */
export class NoTestsWrittenError extends Error {}

export async function writeTests(options: WriteTestsOptions): Promise<WrittenTests> {
  const scenarios = options.scenarios ?? [];
  const first = await ask(options, "");

  if (first.tests.trim().length === 0) {
    throw new NoTestsWrittenError(
      "Nothing came back describing how to check this goof, so there is nothing to build" +
        " against yet. Try again, or say it a different way."
    );
  }

  const missing = missingScenarioCases(first.tests, scenarios);
  if (missing.length === 0) return { ...first, missing };

  /**
   * One more ask, naming the sentences that did not arrive.
   *
   * Separate from the unusable-answer retry inside `ask`, and for a different failure: that one
   * is a vendor returning something unparseable, this is a model paraphrasing a sentence it was
   * told to copy. Worth one small call because the alternative is worse in both directions — a
   * failing case reported to the streamer under a name they never wrote, or a build refused
   * over a quotation mark.
   */
  const second = await ask(options, correctionFor(missing));
  const usage = addUsage(second.usage, [first.usage]);

  return second.tests.trim().length === 0
    ? { tests: first.tests, missing, usage }
    : { tests: second.tests, missing: missingScenarioCases(second.tests, scenarios), usage };
}

async function ask(
  options: WriteTestsOptions,
  correction: string
): Promise<{ tests: string; usage: LlmUsage }> {
  return withOneRetryMetered(
    async (retryCorrection) => {
      const result = await options.provider.generateObject({
        system: buildSystemPrompt(options.example),
        prompt:
          buildTestsPrompt(options.description, options.scenarios ?? []) +
          correction +
          retryCorrection,
        schema: testsSchema,
        maxOutputTokens: MAX_TESTS_OUTPUT_TOKENS,
        reasoning: options.reasoning ?? TESTS_REASONING,
      });
      return { tests: stripFence(result.object.tests), usage: result.usage };
    },
    { onRetry: options.onRetry }
  );
}

/**
 * Appended, never inserted: the prompt's leading bytes are what the vendor's prefix cache keys
 * on, and most of this call's input is served from it.
 */
function correctionFor(missing: Scenario[]): string {
  return (
    "\n\nYour file is missing a case for each of these approved sentences. Write one per" +
    " sentence and name it with the sentence exactly, character for character:\n" +
    missing.map((scenario) => `- ${scenario.text}`).join("\n")
  );
}

/**
 * Which approved sentences have no case named after them.
 *
 * A substring search over the source rather than a parse: the name is a string literal and
 * every quoting style a model might reach for contains the sentence as written. This used to
 * live in `validateBundle`, where it checked a file the round being validated had written; now
 * that the file is written once and handed to every round as fixed input, the only call that
 * can act on the answer is the one that wrote it.
 */
export function missingScenarioCases(tests: string, scenarios: Scenario[]): Scenario[] {
  const flattened = flatten(tests);
  return scenarios.filter((scenario) => !flattened.includes(flatten(scenario.text)));
}

/** Whitespace-insensitive, so a name broken across two source lines still matches. */
function flatten(source: string): string {
  return source.replace(/\s+/g, " ").trim();
}

import { z } from "zod";
import { addUsage, type LlmProvider, type LlmUsage, type ReasoningEffort } from "@goofs/llm";
import { BUNDLE_TEST, type PlatformId } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { stripFence } from "./generate";
import {
  buildReviseTestsPrompt,
  buildSystemPrompt,
  buildTestsPrompt,
  type WorkedExample,
} from "./prompt";
import { withOneRetryMetered, type RetryOptions } from "./retry";
import { runAgent, type ToolCallRow, type ToolResultRow } from "./agent";
import { typecheckTestsFile, type TypeProblem } from "./typecheck";
import { formatValidationProblems } from "./validate";
import type { CodegenTool } from "./tools";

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
export const MAX_TESTS_OUTPUT_TOKENS = 24_000;

/**
 * How hard this call thinks. **`high`, and `low` is a trap** — measured, and the measurement is
 * the most surprising one in this package.
 *
 * On paper `low` wins outright. Four descriptions through `tests-probe` at each setting:
 *
 * | effort | output | thinking | wall (worst) | cases | mechanical problems |
 * |---|---|---|---|---|---|
 * | `high` | 23,546 | 21,162 (90%) | 152s | 12 | 0 |
 * | `low` | 13,054 | 9,895 (76%) | 75s | 14 | 0 |
 *
 * Cheaper, twice as fast, *more* cases and more assertions, nothing failing a lint ban or
 * importing a file that does not exist. Every column says take it.
 *
 * Then read what it wrote. Generating the bingo description both ways — both converging on
 * round one — `low` produced a control panel with **26 controls on it**, having fixed
 * `cell:0`…`cell:24` as twenty-five individual text boxes, where `high` fixed one multiline
 * "one square per line" field. And `low` **dropped a clause of the description**: `high` wrote
 * a case for a chat message matching a square, `low` wrote nothing about chat at all, so the
 * bundle declared no capabilities and the goof ignores it.
 *
 * Neither defect is catchable downstream, and that is the point. **This call fixes the
 * interface every later round is held to**, so the code conformed to those tests perfectly,
 * every check passed, and what came out was a worse goof rather than a failed run. A gate
 * answers once and is scored on its answer; a round is scored on whether it converges; this is
 * scored on a thing nothing measures — whether the goof it implies is one a streamer would
 * want. That is why it sits on the expensive side of the line with the rounds, and why the
 * `low` column being better on every number it can produce is not an argument.
 *
 * What it costs is the wait: 386s against 180s on that generation, paid by a streamer watching
 * a screen. If latency ever becomes the binding constraint, the lever is the round count or
 * streaming progress, not this.
 *
 * Re-measure with `tests-probe --reasoning <none|low|high>` and **read the files** — the
 * mechanical columns scored these two identically. `generate-goof --tests-reasoning` runs the
 * whole pipeline on one.
 */
export const TESTS_REASONING: ReasoningEffort = "high";

export interface WriteTestsOptions {
  provider: LlmProvider;
  example: WorkedExample;
  description: string;
  /** The platform(s) the goof targets — selects the surface and the take steps. */
  platforms?: readonly PlatformId[];
  /** What the streamer approved. Empty for the CLI path: the description is then all there is. */
  scenarios?: Scenario[];
  /** Overrides `TESTS_REASONING`. Exists so the effort can be measured rather than assumed. */
  reasoning?: ReasoningEffort;
  /** See `RetryOptions.onRetry`. The retry's cost is already folded into the returned usage. */
  onRetry?: RetryOptions["onRetry"];
  /**
   * v2 only: tools the model can call during the tests call. Empty/undefined keeps the v1
   * one-shot path; populated routes through the agent loop in `agent.ts`.
   */
  tools?: CodegenTool[];
  /** v2 only: lifecycle events forwarded to `generation_events` for the dashboard timeline. */
  onToolEvent?: (row: ToolCallRow | ToolResultRow) => void;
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
  /**
   * What was still wrong with the file after being asked for twice, if anything.
   *
   * `missing` and `typeProblems` are the two things only the call that wrote the file can act
   * on, so they are reported together on the run rather than left to validation — which cannot
   * see either, because by the time it runs the file is fixed input no round may touch.
   *
   * An empty list is the normal case and means the file compiles against the SDK surface.
   */
  typeProblems: TypeProblem[];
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
  const first = await ask(options, "");

  if (first.tests.trim().length === 0) {
    throw new NoTestsWrittenError(
      "Nothing came back describing how to check this goof, so there is nothing to build" +
        " against yet. Try again, or say it a different way."
    );
  }

  return askAgainIfUnusable(options, first, (correction) => ask(options, correction));
}

async function ask(
  options: WriteTestsOptions,
  correction: string
): Promise<{ tests: string; usage: LlmUsage }> {
  return askWith(
    { ...options, callShape: "tests" },
    buildTestsPrompt(options.description, options.scenarios ?? [], options.platforms),
    correction
  );
}

/**
 * What is still wrong with a written `logic.test.ts`.
 *
 * Two things, checked together and **asked about in one call**. They are both facts about a file
 * that no round may edit, they are both free to detect, and splitting them would mean a file that
 * is both missing a name and not compiling costs two extra model calls rather than one.
 *
 * Structurally the two facts `WrittenTests` already reports, which is deliberate: the second one
 * is not a special case of this gate, it is the same kind of finding — something only the call
 * that wrote the file can fix, checked where the fixing can still happen.
 */
function assessTestsFile(
  tests: string,
  scenarios: Scenario[],
  platforms: readonly PlatformId[] | undefined
): { missing: Scenario[]; typeProblems: TypeProblem[] } {
  return {
    missing: missingScenarioCases(tests, scenarios),
    typeProblems: typecheckTestsFile(tests, platforms ?? []),
  };
}

/**
 * What to say about a file the pipeline has just been handed back, or `""` when there is
 * nothing to say — which is the common case, and the one that keeps a healthy generation at one
 * call.
 *
 * **Appended, never inserted**: the prompt's leading bytes are what the vendor's prefix cache
 * keys on, and most of this call's input is served from it. A correction spliced in anywhere
 * earlier would make this call pay full price on input as well as output.
 */
function correctionFor(report: { missing: Scenario[]; typeProblems: TypeProblem[] }): string {
  if (report.missing.length === 0 && report.typeProblems.length === 0) return "";

  const asksForNames =
    "\n\nYour file is missing a case for each of these approved sentences. Write one per" +
    " sentence and name it with the sentence exactly, character for character:\n" +
    report.missing.map((scenario) => `- ${scenario.text}`).join("\n");

  if (report.typeProblems.length === 0) return asksForNames;

  return (
    "\n\nYour file does not compile. These are the compiler's errors:\n" +
    formatValidationProblems(report.typeProblems).join("\n") +
    // `asksForNames` begins with a blank line of its own, so the two compose.
    (report.missing.length > 0 ? asksForNames : "") +
    "\n\nFix the errors without weakening what the cases assert. Everything else about the" +
    " file is fine."
  );
}

/**
 * One more ask, naming whatever the first answer got wrong, and then the file the run gets.
 *
 * **One** ask, whatever is wrong: a missing case name and a file that does not compile are the
 * same request to the same call, and asking twice about one file the model has just written is
 * two chances to make it worse.
 *
 * Separate from the unusable-answer retry inside `ask`, and for a different failure: that one is
 * a vendor returning something unparseable, this is a model answering with something the
 * pipeline can check and reject. Worth one small call because the alternative is worse in both
 * directions — a failing case reported to the streamer under a name they never wrote or a method
 * that does not exist, or a build refused over a quotation mark.
 *
 * And if the second answer is empty, or worse, the first one is kept with its defects reported.
 * The repair loop is about to spend rounds on this file either way; handing it the best version
 * there is, plus an honest account of what is still wrong with it, beats handing it a file a
 * model rewrote in response to a correction and broke further.
 */
async function askAgainIfUnusable(
  options: WriteTestsOptions,
  first: { tests: string; usage: LlmUsage },
  reask: (correction: string) => Promise<{ tests: string; usage: LlmUsage }>
): Promise<WrittenTests> {
  const report = assessTestsFile(first.tests, options.scenarios ?? [], options.platforms);
  const correction = correctionFor(report);
  if (correction === "") return { tests: first.tests, ...report, usage: first.usage };

  const second = await reask(correction);
  const usage = addUsage(second.usage, [first.usage]);

  return second.tests.trim().length === 0
    ? { tests: first.tests, ...report, usage }
    : { tests: second.tests, ...assessTestsFile(second.tests, options.scenarios ?? [], options.platforms), usage };
}

async function askWith(
  options: {
    provider: LlmProvider;
    example: WorkedExample;
    platforms?: readonly PlatformId[];
    reasoning?: ReasoningEffort;
    onRetry?: RetryOptions["onRetry"];
    /**
     * Which system-prompt shape this call is. `"tests"` for `writeTests`,
     * `"reviseTests"` for `reviseTests` — the two are not the same call from the
     * model's point of view (revise sees the running file as anchor) but they
     * share the testing surface.
     */
    callShape?: "tests" | "reviseTests";
    /** v2 only: tools the model can call. */
    tools?: CodegenTool[];
    /** v2 only: lifecycle events for the dashboard. */
    onToolEvent?: (row: ToolCallRow | ToolResultRow) => void;
  },
  userPrompt: string,
  correction: string
): Promise<{ tests: string; usage: LlmUsage }> {
  return withOneRetryMetered(
    async (retryCorrection) => {
      const system = buildSystemPrompt(
        options.example,
        options.platforms,
        options.callShape ?? "tests"
      );
      const prompt = userPrompt + correction + retryCorrection;
      const useV2 = (options.tools?.length ?? 0) > 0;
      const result = useV2
        ? await runAgent({
            provider: options.provider,
            system,
            prompt,
            schema: testsSchema,
            maxOutputTokens: MAX_TESTS_OUTPUT_TOKENS,
            reasoning: options.reasoning ?? defaultTestsReasoning(options.provider),
            tools: options.tools ?? [],
            ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
          })
        : await options.provider.generateObject({
            system,
            prompt,
            schema: testsSchema,
            maxOutputTokens: MAX_TESTS_OUTPUT_TOKENS,
            reasoning: options.reasoning ?? defaultTestsReasoning(options.provider),
          });
      return { tests: stripFence(result.object.tests), usage: result.usage };
    },
    { onRetry: options.onRetry }
  );
}

/**
 * Per-vendor default effort for the tests call.
 *
 * Vendors whose thinking mode breaks parseable JSON set `jsonSafeReasoning: "none"` on
 * their `VendorSpec`; that surfaces on `provider.agentView.reasoningDefault`. Reading
 * through that field rather than `provider.name === "minimax"` keeps the rule at vendor
 * registration time — when a second such vendor arrives, it adds one line to
 * `vendor.ts:VENDORS`, not a new branch here.
 */
function defaultTestsReasoning(provider: LlmProvider): ReasoningEffort {
  return provider.agentView?.reasoningDefault ?? TESTS_REASONING;
}

export interface ReviseTestsOptions {
  provider: LlmProvider;
  example: WorkedExample;
  description: string;
  /** The platform(s) the goof targets. */
  platforms?: readonly PlatformId[];
  /** The sentences the streamer had approved, with their change merged in. */
  scenarios: Scenario[];
  /** Those sentences before the change — the anchor for cases that must not shift. */
  previousScenarios: Scenario[];
  /** The `logic.test.ts` the running version passes today. */
  previousTests: string;
  reasoning?: ReasoningEffort;
  onRetry?: RetryOptions["onRetry"];
  /** v2 only: tools the model can call. */
  tools?: CodegenTool[];
  /** v2 only: lifecycle events for the dashboard. */
  onToolEvent?: (row: ToolCallRow | ToolResultRow) => void;
}

/**
 * The tests call for **step 13** — rewriting `logic.test.ts` after the streamer's feedback.
 *
 * A revision genuinely changes the acceptance criteria, so unlike a repair round this call
 * *does* rewrite the file. What it must not do is silently drop a case for a sentence the
 * streamer did not touch — those are approved behaviour and the whole reason step 13 keeps
 * scenarios at all. `buildReviseTestsPrompt` shows the current file as the anchor and asks for
 * changes only where the diff marks them; the same `missingScenarioCases` check and one naming
 * correction as `writeTests`, over the full amended list.
 */
export async function reviseTests(options: ReviseTestsOptions): Promise<WrittenTests> {
  const basePrompt = buildReviseTestsPrompt(
    options.description,
    options.previousScenarios,
    options.scenarios,
    options.previousTests,
    options.platforms
  );
  const callShape = { ...options, callShape: "reviseTests" as const };

  const first = await askWith(callShape, basePrompt, "");
  if (first.tests.trim().length === 0) {
    throw new NoTestsWrittenError(
      "Nothing came back for the revised checks, so there is nothing to build the change" +
        " against yet. Try again, or say the change a different way."
    );
  }

  /**
   * The same one-more-ask gate as `writeTests`, and for the same reason: this file is frozen for
   * the revision's rounds exactly as it is for a fresh build's, so a defect the model introduced
   * while rewriting it is one nothing downstream can answer. `reviseTests` has one thing the
   * fresh-build call does not — an anchor to hold onto, which is what makes keeping the first
   * answer when the second is worse more valuable here still.
   */
  return askAgainIfUnusable(options, first, (correction) =>
    askWith(callShape, basePrompt, correction)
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

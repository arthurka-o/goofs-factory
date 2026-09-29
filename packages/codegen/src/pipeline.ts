import { LlmAnswerUnusableError, addUsage, type LlmProvider, type LlmUsage, type ReasoningEffort } from "@goofs/llm";
import type { GoofBundleFiles, PlatformId } from "@goofs/goof-sdk";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { generateBundle, repairBundle, type GeneratedBundle } from "./generate";
import { reviseBundle } from "./revise";
import type { WorkedExample } from "./prompt";
import { reviseTests, writeTests, type WrittenTests } from "./tests";
import { validateBundle, type ValidationProblem } from "./validate";
import type { CodegenTool } from "./tools";
import type { ToolCallRow, ToolResultRow } from "./agent";

/**
 * Describe a goof, get a bundle that validates — or an honest account of why not.
 *
 * The loop is capped and the cap is the point. An uncapped repair loop against a model that
 * is not converging is a way to spend a streamer's tokens on the same wrong answer four
 * hundred times, and the failure it is most likely to hit — a description asking for
 * something the contract cannot express — is one no number of rounds will fix. What happens
 * when the budget runs out is not an exception: it is the escalation path, where the last
 * failure goes in front of the streamer in plain language and their restatement becomes the
 * next round.
 *
 * Compilation is deliberately *not* here. `compileBundle` lives in the runtime, imports the
 * result into the running process, and is the precondition of storage — so it belongs to
 * whoever is about to store the thing. This package's job ends at "these files are valid",
 * which is the part that needs no database, no cache directory and no process to load into,
 * and is therefore the part that can be tested with nothing but a scripted provider.
 */

/**
 * What a round is doing right now.
 *
 * Named for what a person watching would say is happening, not for the function being called:
 * the audience for this is a streamer waiting on a screen, and "typechecking" is the same fact
 * as "checking it" in a language nobody has to translate.
 */
export type GenerationPhase =
  | "specifying"
  | "writing"
  /** Step 13, round one: editing the running bundle rather than writing a new one. */
  | "revising"
  | "fixing"
  | "checking"
  | "testing";

export interface GenerationAttempt {
  /** 1 is the first generation; every round after it is a repair. */
  round: number;
  files: GoofBundleFiles;
  /** Empty on the round that succeeded. */
  problems: ValidationProblem[];
  usage: LlmUsage;
}

export interface GenerationResult {
  ok: boolean;
  name: string;
  summary: string;
  /**
   * The acceptance criteria this run was built against, and what writing them cost.
   *
   * On the result rather than only inside `files` because the two are different claims: the
   * file is part of the bundle, and *this* is the record of a call that happened before any
   * round, including which approved sentences never came back as a case name.
   */
  tests: WrittenTests;
  /** The last bundle produced — valid when `ok`, the closest miss otherwise. */
  files: GoofBundleFiles;
  /** Why the last bundle is not acceptable. Empty when `ok`. */
  problems: ValidationProblem[];
  /**
   * What the round that produced `files` admitted it could not fully do, from
   * `bundleSchema.caveats`. Only meaningful when `ok` — a bundle that still has `problems` is
   * going to another round anyway, and whatever it disclosed about a request it did not even
   * validate yet is not this run's last word on the subject.
   */
  caveats: string[];
  attempts: GenerationAttempt[];
  usage: TotalUsage;
  /**
   * A repair round reported the exact same `problems` its predecessor did — false when `ok`.
   *
   * The loop stopped before `attempts.length` reached `maxAttempts` because another round was
   * never going to answer differently: a round is handed the previous round's failures and
   * free to rewrite anything *but* `logic.test.ts`, so a repeat means the file, not the code,
   * is what has to change — most often an assertion `logic.test.ts` cannot pass no matter what
   * the bundle does (`goof.audio.play` with no clip ever assigned is the one seen so far). That
   * is not the streamer's sentence being wrong, so a caller must not read `stuck` the way it
   * reads an ordinary non-convergent `problems` list — see `failingScenarioNames` at the call
   * site, which this is meant to bypass.
   */
  stuck: boolean;
}

/**
 * Every call this run made, summed.
 *
 * Kept per provider and model rather than as one pair of numbers, because that is what a
 * usage row needs and the rate hangs off the model that answered. Nothing prices it here —
 * pricing is a layer above, and the rates are still an open question.
 */
export interface TotalUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /**
   * The cached subset of `inputTokens`, summed over the rounds that reported one — see
   * `LlmUsage.cachedInputTokens`. Undefined when no round reported, which is how a vendor
   * that does not say stays distinguishable from a run that cached nothing.
   *
   * Worth watching per run rather than per call: round 1 writes the prefix and rounds 2+ read
   * it, so a single number here answers whether repair rounds cost what they appear to.
   */
  cachedInputTokens?: number;
  /**
   * The thinking subset of `outputTokens`, summed the same way. Worth having on the total
   * rather than only per round, because reasoning is the largest single line in a generation's
   * bill and the round breakdown does not add itself up.
   */
  reasoningTokens?: number;
  provider: string;
  model: string;
}

export interface PipelineOptions {
  provider: LlmProvider;
  example: WorkedExample;
  description: string;
  /**
   * The platform(s) the streamer picked at step 0. Threaded into every prompt: it selects the
   * platform surface (`goof.twitch` and the take steps for a Twitch goof), the `start`
   * signature, and what triage/drafting count as buildable. Empty for the neutral core only.
   */
  platforms?: readonly PlatformId[];
  /**
   * Overrides `BUNDLE_REASONING` for every round of this run. Exists so that the effort behind
   * the most expensive call in the system can be measured rather than assumed — see the table
   * on `BUNDLE_REASONING`.
   */
  reasoning?: ReasoningEffort;
  /**
   * Overrides `TESTS_REASONING` for the call that writes the acceptance tests.
   *
   * Separate from `reasoning` because they are separate decisions on separate evidence — the
   * rounds' effort was measured and the tests call's was argued — and because measuring one
   * requires holding the other still.
   */
  testsReasoning?: ReasoningEffort;
  onRetry?: (err: LlmAnswerUnusableError) => void;
  /**
   * What the streamer approved at step 5, when the caller has any.
   *
   * The description with its ambiguity already resolved — by someone who read the resolution
   * and corrected it. It reaches both prompts and both halves of validation, so a bundle is
   * held to the sentences rather than to a re-reading of the paragraph they came from.
   *
   * Optional because the CLI generates without them and bundles written before they existed
   * still have to validate. Empty means the static checks alone, which is what "validated"
   * meant until now.
   */
  scenarios?: Scenario[];
  /** Total model calls allowed: one generation plus the repair rounds after it. */
  maxAttempts?: number;
  /** Called as each round finishes, so a caller can report progress as it happens. */
  onAttempt?: (attempt: GenerationAttempt) => void;
  /**
   * Called once the acceptance tests are written, before the first round is asked for.
   *
   * The same contract as `onAttempt`: this is a billed call, and a caller that meters rounds
   * and not this one is losing money it will never see again. It fires as soon as the call
   * returns, so a run that dies in round one has still recorded what the tests cost.
   */
  onTests?: (written: WrittenTests) => void;
  /**
   * Called as each round *starts* a step, so a caller can report progress inside a round.
   *
   * A round is where the time goes — a model call is tens of seconds, and `onAttempt` fires
   * only once it is over. Without this, everything between "started" and "round 1 finished" is
   * one undifferentiated wait, which is indistinguishable on screen from nothing happening.
   */
  onPhase?: (phase: GenerationPhase, round: number) => void;
  /**
   * Runs the bundle's own `logic.test.ts` and reports what failed, as problems the repair
   * round can act on.
   *
   * **Passed in rather than imported**, because running a bundle means compiling it and
   * importing the result, and this package deliberately executes nothing it generates —
   * everything else here is a static read. The runtime already owns that machinery in its
   * loader; handing it over as a function keeps the one place that esbuilds generated code
   * as the one place that esbuilds generated code.
   *
   * Optional, and a caller that omits it gets the static checks alone. That is the honest
   * default: without this, "validated" means well-formed, never right.
   */
  runTests?: (files: GoofBundleFiles) => Promise<ValidationProblem[]>;
  /**
   * v2 only: tools the model can call. Empty/undefined routes every round through the v1
   * one-shot `provider.generateObject` path; populated routes every round (the tests call
   * and the bundle calls) through the agent loop in `agent.ts`. Default `codegenTools` is
   * what every v2 caller will pass; left undefined here so v1 callers see no behaviour
   * change.
   */
  tools?: CodegenTool[];
  /**
   * v2 only: lifecycle events for the agent loop, forwarded from the agent to the caller
   * so the run can write `generation_events` rows for the dashboard's "model activity"
   * timeline. Wired through every round's call site unchanged.
   */
  onToolEvent?: (row: ToolCallRow | ToolResultRow) => void;
}

/**
 * Total model calls a generation may make: one to write the bundle, the rest to repair it.
 *
 * **Three, lowered from four**, and the number is a bet against the data rather than from it.
 * A non-converging run is the most expensive thing this system does — every round is a fresh
 * ~17k-in/9k-out call whose output is never cached, and a run that gives up has bought
 * nothing with any of it.
 *
 * But cutting it further is a false economy, and nearly was here. Of the four real runs on
 * record, three converged by round two and Burning Chatter converged on round *three* — so a
 * limit of two would have failed a generation that worked, charged for two rounds, produced
 * no goof, and sent the streamer back to type it again. The cheapest possible outcome is a
 * run that converges; the second cheapest is one that gives up early; the most expensive by
 * far is one that gives up just before it would have succeeded.
 *
 * Revisit when the generation event log (`generation_events`, `kind = "round"`) has enough
 * rows to say where convergence actually falls off. Four runs is not a distribution.
 */
export const DEFAULT_MAX_ATTEMPTS = 3;

export async function generateGoof(options: PipelineOptions): Promise<GenerationResult> {
  const maxAttempts = requireAttempts(options.maxAttempts);

  /**
   * The tests, first, and by their own call.
   *
   * Before the loop rather than inside it, and once rather than per round: these are what
   * "correct" means for this run, so a round that could change them is a round grading its own
   * homework — see `tests.ts`. Every round below is handed the same file and answers with the
   * five sources only.
   *
   * It throws rather than degrading when nothing comes back. A generation with no acceptance
   * criteria is what this step exists to prevent, and reaching it by accident would cost three
   * rounds instead of one small call.
   */
  options.onPhase?.("specifying", 1);
  const tests = await writeTests({
    provider: options.provider,
    example: options.example,
    description: options.description,
    platforms: options.platforms,
    scenarios: options.scenarios,
    ...(options.testsReasoning === undefined ? {} : { reasoning: options.testsReasoning }),
    onRetry: options.onRetry,
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
  });
  options.onTests?.(tests);

  return runRepairLoop({
    maxAttempts,
    provider: options.provider,
    scenarios: options.scenarios,
    platforms: options.platforms,
    tests,
    firstPhase: "writing",
    onRetry: options.onRetry,
    onAttempt: options.onAttempt,
    onPhase: options.onPhase,
    runTests: options.runTests,
    produceRound: ({ latest, problems, onRetry }) =>
      latest === undefined
        ? generateBundle({
            provider: options.provider,
            example: options.example,
            description: options.description,
            platforms: options.platforms,
            scenarios: options.scenarios,
            ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
            onRetry,
            tests: tests.tests,
            callShape: "bundleFirst",
            ...(options.tools === undefined ? {} : { tools: options.tools }),
            ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
          })
        : repairBundle({
            provider: options.provider,
            example: options.example,
            description: options.description,
            platforms: options.platforms,
            scenarios: options.scenarios,
            ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
            onRetry,
            tests: tests.tests,
            files: latest.files,
            // The name and the summary, so an edit-based round has somewhere to carry them
            // from. A repair does not rename a goof, and with no answer schema to put them
            // in they would otherwise be lost on the first repair.
            previous: latest,
            problems,
            callShape: "bundle",
            ...(options.tools === undefined ? {} : { tools: options.tools }),
            ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
          }),
  });
}

/**
 * What a step-13 revision needs on top of a generation: the bundle it is editing, and the
 * streamer's feedback that says how.
 *
 * `scenarios` is the amended list — the sentences the running version was built against, with
 * the change merged in. `previousScenarios` and `currentFiles` are the running version. The
 * pipeline is otherwise identical to `generateGoof`: `reviseTests` in place of `writeTests`,
 * `reviseBundle` as round one, and every round after it an ordinary `repairBundle` — a revision
 * that fails to validate or fails a test is a repair like any other.
 */
export interface RevisePipelineOptions {
  provider: LlmProvider;
  example: WorkedExample;
  /** The living description on the definition. */
  description: string;
  /** The platform(s) the definition targets — fixed at generation, carried on every version. */
  platforms?: readonly PlatformId[];
  /** The streamer's feedback, verbatim. */
  feedback: string;
  /** The sentences the running version was built against. */
  previousScenarios: Scenario[];
  /** Those sentences with the change merged in. */
  scenarios: Scenario[];
  /** The running version's bundle. `logic.test.ts` is read from it if `currentTests` is unset. */
  currentFiles: GoofBundleFiles;
  /** The running version's `logic.test.ts`. Defaults to `currentFiles[logic.test.ts]`. */
  currentTests?: string;
  /**
   * The running version's name, carried to an edit-shaped round — which cannot answer a name,
   * because the answer schema has one field and it is not that. See `ReviseOptions.name`.
   */
  name?: string;
  /** The running version's summary, for the same reason. */
  summary?: string;
  reasoning?: ReasoningEffort;
  testsReasoning?: ReasoningEffort;
  maxAttempts?: number;
  onRetry?: (err: LlmAnswerUnusableError) => void;
  onAttempt?: (attempt: GenerationAttempt) => void;
  onTests?: (written: WrittenTests) => void;
  onPhase?: (phase: GenerationPhase, round: number) => void;
  runTests?: (files: GoofBundleFiles) => Promise<ValidationProblem[]>;
  /** v2 only: tools the model can call. */
  tools?: CodegenTool[];
  /** v2 only: lifecycle events for the dashboard. */
  onToolEvent?: (row: ToolCallRow | ToolResultRow) => void;
}

export async function reviseGoof(options: RevisePipelineOptions): Promise<GenerationResult> {
  const maxAttempts = requireAttempts(options.maxAttempts);
  const previousTests = options.currentTests ?? options.currentFiles[BUNDLE_TEST] ?? "";

  options.onPhase?.("specifying", 1);
  const tests = await reviseTests({
    provider: options.provider,
    example: options.example,
    description: options.description,
    platforms: options.platforms,
    scenarios: options.scenarios,
    previousScenarios: options.previousScenarios,
    previousTests,
    ...(options.testsReasoning === undefined ? {} : { reasoning: options.testsReasoning }),
    onRetry: options.onRetry,
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
  });
  options.onTests?.(tests);

  return runRepairLoop({
    maxAttempts,
    provider: options.provider,
    scenarios: options.scenarios,
    platforms: options.platforms,
    tests,
    firstPhase: "revising",
    onRetry: options.onRetry,
    onAttempt: options.onAttempt,
    onPhase: options.onPhase,
    runTests: options.runTests,
    produceRound: ({ latest, problems, onRetry }) =>
      latest === undefined
        ? reviseBundle({
            provider: options.provider,
            example: options.example,
            description: options.description,
            platforms: options.platforms,
            feedback: options.feedback,
            previousScenarios: options.previousScenarios,
            scenarios: options.scenarios,
            files: options.currentFiles,
            tests: tests.tests,
            ...(options.name === undefined ? {} : { name: options.name }),
            ...(options.summary === undefined ? {} : { summary: options.summary }),
            ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
            onRetry,
            ...(options.tools === undefined ? {} : { tools: options.tools }),
            ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
          })
        : repairBundle({
            provider: options.provider,
            example: options.example,
            description: options.description,
            platforms: options.platforms,
            scenarios: options.scenarios,
            ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
            onRetry,
            tests: tests.tests,
            files: latest.files,
            previous: latest,
            problems,
            ...(options.tools === undefined ? {} : { tools: options.tools }),
            ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
          }),
  });
}

// Before the tests call rather than after the loop, where it used to live: a caller error that
// costs a model call is a caller error that costs money.
function requireAttempts(requested: number | undefined): number {
  const maxAttempts = requested ?? DEFAULT_MAX_ATTEMPTS;
  if (maxAttempts < 1) {
    throw new Error(`maxAttempts must be at least 1, got ${maxAttempts}`);
  }
  return maxAttempts;
}

/**
 * The capped repair loop, shared by `generateGoof` and `reviseGoof`.
 *
 * Everything that differs between a fresh build and a revision is decided by `produceRound` and
 * `firstPhase`; the loop itself — validate, run the tests, record the round, absorb an unusable
 * answer as a billed failed round, stop on convergence — is identical, and was identical before
 * step 13 too (it is why `repairBundle` already took `scenarios` and `tests`).
 */
async function runRepairLoop(params: {
  maxAttempts: number;
  provider: LlmProvider;
  scenarios: Scenario[] | undefined;
  platforms: readonly PlatformId[] | undefined;
  tests: WrittenTests;
  firstPhase: "writing" | "revising";
  produceRound: (args: {
    latest: GeneratedBundle | undefined;
    problems: ValidationProblem[];
    onRetry: (err: LlmAnswerUnusableError) => void;
  }) => Promise<GeneratedBundle>;
  onRetry?: (err: LlmAnswerUnusableError) => void;
  onAttempt?: (attempt: GenerationAttempt) => void;
  onPhase?: (phase: GenerationPhase, round: number) => void;
  runTests?: (files: GoofBundleFiles) => Promise<ValidationProblem[]>;
}): Promise<GenerationResult> {
  const attempts: GenerationAttempt[] = [];
  let latest: GeneratedBundle | undefined;
  let problems: ValidationProblem[] = [];
  let stuck = false;

  for (let round = 1; round <= params.maxAttempts; round++) {
    params.onPhase?.(latest === undefined ? params.firstPhase : "fixing", round);

    /**
     * What a discarded first answer cost, when a round had to ask twice.
     *
     * Collected rather than dropped, and folded into the round's own usage below: the retry
     * lives inside the model call precisely so a vendor hiccup does not consume a round, but it
     * is still a billed call, and a round that quietly paid twice must not report the same
     * number as one that paid once.
     */
    const discarded: LlmUsage[] = [];
    const onRetry = (err: LlmAnswerUnusableError) => {
      if (err.usage) discarded.push(err.usage);
      params.onRetry?.(err);
    };

    let written: GeneratedBundle;
    try {
      written = await params.produceRound({ latest, problems, onRetry });
    } catch (err) {
      /**
       * A round that was billed and produced nothing usable.
       *
       * Recorded as a failed round rather than left by exception: `onAttempt` is where both the
       * attempt row and the usage row are written, so a throw would take the spend with it. Only
       * `LlmAnswerUnusableError` is absorbed — no credentials, an exhausted balance and a dead
       * network cost nothing, fail identically next time, and must not burn the round budget.
       */
      if (!(err instanceof LlmAnswerUnusableError)) throw err;

      const unusable: ValidationProblem = { file: "", line: 0, message: unusableMessage(err) };
      const failed: GenerationAttempt = {
        round,
        files: latest?.files ?? {},
        problems: [unusable],
        usage: addUsage(
          err.usage ?? {
            provider: params.provider.name,
            model: params.provider.model,
            inputTokens: 0,
            outputTokens: 0,
          },
          discarded
        ),
      };
      attempts.push(failed);
      params.onAttempt?.(failed);
      // Appended to what the next round already had to fix, not substituted for it.
      problems = [...problems, unusable];
      continue;
    }
    latest = written;

    // Snapshot before this round's own result overwrites it — the value a repair round was
    // handed, not the value it produced, is what "no progress" compares against below.
    const previousProblems = problems;

    params.onPhase?.("checking", round);
    problems = validateBundle(latest.files, {
      scenarios: params.scenarios,
      platforms: params.platforms,
    }).problems;

    // Only once the static checks pass: a bundle that does not typecheck cannot be compiled,
    // and reporting "your tests did not run" alongside the type error that stopped them is
    // noise in front of the thing to fix.
    if (problems.length === 0 && params.runTests) {
      params.onPhase?.("testing", round);
      problems = await params.runTests(latest.files);
    }

    const attempt: GenerationAttempt = {
      round,
      files: latest.files,
      problems,
      usage: addUsage(latest.usage, discarded),
    };
    attempts.push(attempt);
    params.onAttempt?.(attempt);

    if (problems.length === 0) break;

    /**
     * A round is handed the previous round's `problems` and is free to rewrite every file but
     * `logic.test.ts`. Coming back with the *exact same* `problems` means that freedom did not
     * matter — no rewrite of the files a round is allowed to touch changed the outcome, which is
     * the signature of an assertion `logic.test.ts` cannot pass regardless of the bundle (see
     * `GenerationResult.stuck`). Spending the remaining rounds asks the same question again for
     * the same answer, so this stops rather than exhausting `maxAttempts`.
     */
    if (round > 1 && sameProblems(previousProblems, problems)) {
      stuck = true;
      break;
    }
  }

  /**
   * `latest` is undefined when every round threw before writing anything, which is a real run
   * with real rows behind it. It reports as a failed run rather than an exception, so the
   * attempts it already recorded are what the caller sees.
   */
  if (latest === undefined) {
    return {
      ok: false,
      name: "",
      summary: "",
      tests: params.tests,
      files: {},
      problems,
      caveats: [],
      attempts,
      usage: totalUsage(attempts, params.tests, params.provider),
      stuck: false,
    };
  }

  return {
    ok: problems.length === 0,
    stuck,
    name: latest.name,
    summary: latest.summary,
    tests: params.tests,
    files: latest.files,
    problems,
    caveats: latest.caveats,
    attempts,
    usage: totalUsage(attempts, params.tests, params.provider),
  };
}

/**
 * Same problems, same order — rounds run deterministically enough (fixed test order, fixed
 * validation order) that a real "no progress" case reproduces the list exactly, and a partial
 * improvement does not. Order-sensitive is deliberate: treating a reshuffled list as identical
 * would risk calling a round stuck when it just fixed one thing and broke another in the same
 * position, which is progress of a kind and should get another attempt.
 */
function sameProblems(a: ValidationProblem[], b: ValidationProblem[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (problem, i) =>
      problem.file === b[i].file &&
      problem.line === b[i].line &&
      problem.message === b[i].message
  );
}

/**
 * Phrased for the repair prompt that will read it, not for a log. The next round is being told
 * what went wrong with the last one, and "the model's answer was not valid JSON" is something
 * it can act on; a stack trace is not.
 */
function unusableMessage(err: LlmAnswerUnusableError): string {
  const partial = err.text?.trim();
  return partial === undefined || partial.length === 0
    ? "The previous round's answer could not be read as a bundle. Answer with the complete JSON object the schema describes."
    : `The previous round's answer could not be read as a bundle — it ended after ${partial.length} characters, so it was probably cut short or malformed. Answer with the complete JSON object the schema describes, and keep the files compact.`;
}

/**
 * Every call this run made, rounds and the tests call alike.
 *
 * The tests call is counted here rather than kept separate because this number answers "what
 * did generating this goof cost", and a call left out of it is a call nobody is billed for.
 * `attempts` stays rounds-only — a round is a bundle that was written and checked, and the
 * tests call is neither.
 */
function totalUsage(
  attempts: GenerationAttempt[],
  tests: WrittenTests,
  provider: LlmProvider
): TotalUsage {
  const usages = [tests.usage, ...attempts.map((attempt) => attempt.usage)];
  const reported = usages.filter((usage) => usage.cachedInputTokens !== undefined);
  const thought = usages.filter((usage) => usage.reasoningTokens !== undefined);
  return {
    calls: usages.length,
    inputTokens: usages.reduce((sum, usage) => sum + usage.inputTokens, 0),
    outputTokens: usages.reduce((sum, usage) => sum + usage.outputTokens, 0),
    ...(reported.length === 0
      ? {}
      : {
          cachedInputTokens: reported.reduce(
            (sum, usage) => sum + (usage.cachedInputTokens ?? 0),
            0
          ),
        }),
    ...(thought.length === 0
      ? {}
      : {
          reasoningTokens: thought.reduce((sum, usage) => sum + (usage.reasoningTokens ?? 0), 0),
        }),
    provider: usages[0]?.provider ?? provider.name,
    model: usages[0]?.model ?? provider.model,
  };
}

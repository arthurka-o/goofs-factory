import type { LlmProvider, LlmUsage } from "@goofs/llm";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { generateBundle, repairBundle, type GeneratedBundle } from "./generate";
import type { WorkedExample } from "./prompt";
import { validateBundle, type ValidationProblem } from "./validate";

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
export type GenerationPhase = "writing" | "fixing" | "checking" | "testing";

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
  /** The last bundle produced — valid when `ok`, the closest miss otherwise. */
  files: GoofBundleFiles;
  /** Why the last bundle is not acceptable. Empty when `ok`. */
  problems: ValidationProblem[];
  attempts: GenerationAttempt[];
  usage: TotalUsage;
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
  provider: string;
  model: string;
}

export interface PipelineOptions {
  provider: LlmProvider;
  example: WorkedExample;
  description: string;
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
}

export const DEFAULT_MAX_ATTEMPTS = 4;

export async function generateGoof(options: PipelineOptions): Promise<GenerationResult> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const attempts: GenerationAttempt[] = [];
  let latest: GeneratedBundle | undefined;
  let problems: ValidationProblem[] = [];

  for (let round = 1; round <= maxAttempts; round++) {
    options.onPhase?.(latest === undefined ? "writing" : "fixing", round);
    latest =
      latest === undefined
        ? await generateBundle(options)
        : await repairBundle({ ...options, files: latest.files, problems });

    options.onPhase?.("checking", round);
    problems = validateBundle(latest.files, { scenarios: options.scenarios }).problems;

    // Only once the static checks pass: a bundle that does not typecheck cannot be compiled,
    // and reporting "your tests did not run" alongside the type error that stopped them is
    // noise in front of the thing to fix.
    if (problems.length === 0 && options.runTests) {
      options.onPhase?.("testing", round);
      problems = await options.runTests(latest.files);
    }

    const attempt: GenerationAttempt = {
      round,
      files: latest.files,
      problems,
      usage: latest.usage,
    };
    attempts.push(attempt);
    options.onAttempt?.(attempt);

    if (problems.length === 0) break;
  }

  // `latest` is assigned on the first iteration and `maxAttempts` below 1 is a caller error,
  // not a state this should invent an empty bundle for.
  if (latest === undefined) {
    throw new Error(`maxAttempts must be at least 1, got ${maxAttempts}`);
  }

  return {
    ok: problems.length === 0,
    name: latest.name,
    summary: latest.summary,
    files: latest.files,
    problems,
    attempts,
    usage: totalUsage(attempts, options.provider),
  };
}

function totalUsage(attempts: GenerationAttempt[], provider: LlmProvider): TotalUsage {
  return {
    calls: attempts.length,
    inputTokens: attempts.reduce((sum, a) => sum + a.usage.inputTokens, 0),
    outputTokens: attempts.reduce((sum, a) => sum + a.usage.outputTokens, 0),
    provider: attempts[0]?.usage.provider ?? provider.name,
    model: attempts[0]?.usage.model ?? provider.model,
  };
}

import { BUNDLE_TEST } from "@goofs/goof-sdk";
import { formatValidationProblems, type GenerationResult, type TriageVerdict, type ValidationProblem } from "@goofs/codegen";
import type { GenerationJob, Scenario, TriageReport } from "@goofs/types";

const MAX_SHOWN_PROBLEMS = 6;
export { MAX_SHOWN_PROBLEMS };

/**
 * The verdict as the screen has to present it, or `undefined` for a description that goes
 * straight through.
 *
 * A **partial yes stops here rather than building the narrower goof quietly.** Triage is
 * allowed to propose dropping a clause; it is not allowed to decide on the streamer's behalf
 * that they did not want it. That is the exact failure the first generated goof showed — it
 * defaulted a fork nobody was asked about, and the goof was wrong in a way no check could see.
 * The screen puts the narrowed description back in the box, editable, so what gets built is
 * still a sentence the streamer chose.
 */
export function toTriageReport(verdict: TriageVerdict): TriageReport | undefined {
  if (verdict.verdict === "cannot_build") {
    return {
      outcome: "cannot_build",
      reason: verdict.reason,
      missing: verdict.missing,
      overridable: true,
    };
  }

  if (verdict.verdict === "will_not_build") {
    return { outcome: "will_not_build", reason: verdict.reason, overridable: false };
  }

  if (verdict.dropped !== undefined && verdict.buildable !== undefined) {
    return {
      outcome: "partial",
      reason: verdict.reason,
      dropped: verdict.dropped,
      buildable: verdict.buildable,
      overridable: true,
    };
  }

  return undefined;
}

/**
 * Which approved sentences the last round could not satisfy, matched back from the test
 * failures by name.
 *
 * The test worker reports a failed case as `` `${caseName}: ${error}` `` on `logic.test.ts`
 * with line 0, and the case name is the scenario text verbatim — that binding is the whole
 * point of drafting sentences the streamer approves. So a problem whose file is the test file
 * and whose message starts with a known scenario is a failing scenario; anything else
 * (a type error, a lint ban, the "you approved N sentences" shape check) is not.
 */
export function failingScenarioNames(
  problems: ValidationProblem[],
  scenarios: Scenario[]
): string[] {
  const texts = new Set(scenarios.map((scenario) => scenario.text));
  const failing = new Set<string>();
  for (const problem of problems) {
    if (problem.file !== BUNDLE_TEST || problem.line !== 0) continue;
    const split = problem.message.indexOf(": ");
    if (split < 0) continue;
    const name = problem.message.slice(0, split);
    if (texts.has(name)) failing.add(name);
  }
  return [...failing];
}

/**
 * What a non-`ok` result means for the job screen — and the one place `result.stuck` changes
 * the answer.
 *
 * An ordinary non-convergent run failed on the streamer's own words: `failingScenarioNames`
 * names the approved sentence a round could not satisfy, and "reword it" is honest advice — a
 * clearer sentence might genuinely help. A *stuck* run (`GenerationResult.stuck`) failed
 * because a round came back with the identical `problems` its predecessor had, which points at
 * `logic.test.ts` itself — an assertion no bundle could ever satisfy, most often — not at
 * anything the streamer wrote. Telling them to reword their sentence would send them chasing a
 * defect that survives the reword unchanged, so a stuck run gets no `failingScenarios` and a
 * generic message instead, the same "something went wrong, try again" a compile error already
 * gets.
 */
export function applyGenerationFailure(
  job: GenerationJob,
  result: GenerationResult,
  scenarios: Scenario[]
): "failed-nonconvergent" | "failed-stuck" {
  job.status = "failed";
  job.phase = undefined;
  job.problems = formatValidationProblems(result.problems, MAX_SHOWN_PROBLEMS);

  if (result.stuck) {
    job.error =
      "Generating this failed on our side, not because of anything in your description. Try again.";
    return "failed-stuck";
  }

  const failing = failingScenarioNames(result.problems, scenarios);
  if (failing.length > 0) job.failingScenarios = failing;
  return "failed-nonconvergent";
}

/**
 * Re-exported so callers that already pull helpers from this module do not also have to import
 * from `@goofs/codegen` just for the test failure matcher.
 */
export type { Scenario };

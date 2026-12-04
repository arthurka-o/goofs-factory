/**
 * Reading problems: the two places a `Problem[]` is turned into something a person or a model
 * reads. Kept beside the type so the wording is stated once.
 */
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import type { Problem, Scenario } from "@goofs/types";
import { MAX_PROBLEMS_SHOWN } from "./caps";

/**
 * `file:line: message`, capped. The form the repair loop has always fed back: a problem the model
 * cannot locate is a problem it rewrites the file to avoid.
 */
export function formatProblems(problems: Problem[], limit = MAX_PROBLEMS_SHOWN): string[] {
  const shown = problems.slice(0, limit).map((problem) => {
    const where = problem.file
      ? problem.line > 0
        ? `${problem.file}:${problem.line}: `
        : `${problem.file}: `
      : "";
    return `${where}${problem.message}`;
  });

  if (problems.length > shown.length) {
    shown.push(
      `...and ${problems.length - shown.length} more, most of them likely downstream of the above.`
    );
  }
  return shown;
}

/**
 * Which approved sentences the last run could not satisfy, matched back from the test failures
 * by name. The test runner reports a failed case as `` `${caseName}: ${error}` `` on the test
 * file with line 0, and the case name is the sentence verbatim — that binding is the whole point
 * of drafting sentences the streamer approves. A type error or a lint ban is not a failing
 * sentence.
 */
export function failingScenarioNames(problems: Problem[], scenarios: Scenario[]): string[] {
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

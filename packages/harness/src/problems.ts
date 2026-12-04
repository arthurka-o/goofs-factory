/**
 * Reading problems: the places a `Problem[]` is turned into something a person or a model
 * reads, and the one guard that keeps a chat turn from quietly weakening an approved test.
 */
import ts from "typescript";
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

/**
 * Sentences whose case was rewritten even though nobody asked for it.
 *
 * A chat turn may edit `logic.test.ts`, and "every approved sentence still has a case" is not a
 * guard on its own: a model satisfies it with an empty case body. What a turn may do is add a
 * case for a sentence the streamer just sent and drop the case for one they removed. A case
 * whose sentence did not change has to come back byte-identical (whitespace aside), so a turn
 * that cannot make the request without touching an approved assertion fails and says which
 * sentence is in the way — rather than shipping a goof that passes a test it rewrote.
 *
 * A case is the object literal carrying a `name` string, which is how `logic.test.ts` is written
 * against `GoofTestCase`. Parsed rather than matched by text, because the body is code.
 */
export function rewrittenCases(previous: string, next: string, unchanged: Scenario[]): string[] {
  const before = caseBodies(previous);
  const after = caseBodies(next);
  return unchanged
    .map((scenario) => scenario.text)
    .filter((text) => {
      const was = before.get(text);
      return was !== undefined && after.has(text) && after.get(text) !== was;
    });
}

function caseBodies(source: string): Map<string, string> {
  const file = ts.createSourceFile(BUNDLE_TEST, source, ts.ScriptTarget.ES2022, true);
  const bodies = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        if (!ts.isIdentifier(property.name) || property.name.text !== "name") continue;
        if (!ts.isStringLiteralLike(property.initializer)) continue;
        bodies.set(property.initializer.text, flatten(node.getText(file)));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return bodies;
}

function flatten(source: string): string {
  return source.replace(/\s+/g, " ").trim();
}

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
 * Only a failed test case counts: the runner reports it as `${caseName}: ${error}` on the test file at line 0.
 * A type error or a lint ban is not a failing sentence.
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

/** A turn may add a case only for a sentence the streamer just sent and drop one only for a sentence they removed; any other case must return byte-identical, whitespace aside. */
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

import { checkBundleShape, type GoofBundleFiles } from "@goofs/goof-sdk";
import { lintBundle } from "./rules";
import { typecheckBundle, type TypeProblem } from "./typecheck";

/**
 * Everything that must be true of a bundle before it is worth compiling, in one pass.
 *
 * One pass rather than a chain of gates, because the consumer is a repair loop with a hard
 * round budget: a validator that stops at the first failing stage spends a whole round —
 * a model call, tokens, and a slice of the budget — teaching the model about one problem at
 * a time. Reporting the lint bans and the type errors together costs nothing extra and lets
 * one round fix both.
 *
 * The exception is the shape check, which does gate. Typechecking a bundle with no
 * `state.ts` produces a page of unresolved-import noise about a file the model already knows
 * it did not write.
 */

export interface ValidationProblem {
  /** Bundle-relative, or `""` for a problem about the bundle as a whole. */
  file: string;
  /** 1-based, or 0 where the problem is about a file rather than a line in it. */
  line: number;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  problems: ValidationProblem[];
}

/**
 * How many problems a repair round is shown.
 *
 * One mistake in `state.ts` can produce forty errors in the two files that read it, and a
 * prompt listing all forty buries the one that caused them. The model fixes what it sees;
 * what it needs to see is the head of the cascade.
 */
export const MAX_REPORTED_PROBLEMS = 25;

export function validateBundle(files: GoofBundleFiles): ValidationResult {
  const shape: ValidationProblem[] = checkBundleShape(files).map((problem) => ({
    file: problem.file ?? "",
    line: 0,
    message: problem.message,
  }));
  if (shape.length > 0) return { ok: false, problems: shape };

  const problems: ValidationProblem[] = [
    ...lintBundle(files),
    ...typecheckBundle(files).map(toValidationProblem),
  ];

  return { ok: problems.length === 0, problems };
}

function toValidationProblem(problem: TypeProblem): ValidationProblem {
  return { file: problem.file, line: problem.line, message: problem.message };
}

/**
 * `file:line: message`, which is the form the first build's repair loop fed back and the one
 * part of it worth keeping — a problem the model cannot locate is a problem it rewrites the
 * file to avoid.
 */
export function formatValidationProblems(
  problems: ValidationProblem[],
  limit = MAX_REPORTED_PROBLEMS
): string[] {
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

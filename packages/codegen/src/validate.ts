import {
  BUNDLE_CAPABILITIES,
  BUNDLE_TEST,
  checkBundleShape,
  RESERVED_CAPABILITIES,
  type GoofBundleFiles,
  type PlatformId,
} from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { checkPolledControls, lintBundle } from "./rules";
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

export interface ValidateOptions {
  /**
   * What the streamer approved, when there is anything — a bundle generated before scenarios
   * existed, or from the CLI, is validated against the static checks alone.
   */
  scenarios?: Scenario[];
  /**
   * The platform(s) the goof picked at step 0. A `twitch:*` capability is only valid for a goof
   * that picked Twitch; absent / empty means the neutral core only.
   */
  platforms?: readonly PlatformId[];
}

export function validateBundle(
  files: GoofBundleFiles,
  options: ValidateOptions = {}
): ValidationResult {
  const shape: ValidationProblem[] = checkBundleShape(files).map((problem) => ({
    file: problem.file ?? "",
    line: 0,
    message: problem.message,
  }));
  if (shape.length > 0) return { ok: false, problems: shape };

  const problems: ValidationProblem[] = [
    ...lintBundle(files),
    // Not in `lintBundle`, and deliberately: the loader treats a lint problem as a reason to
    // refuse to load a bundle, which is right for a banned API and wrong for a control that
    // is missing a declaration. See `checkPolledControls` for the whole argument.
    ...checkPolledControls(files),
    ...typecheckBundle(files, options.platforms ?? []).map(toValidationProblem),
    ...checkScenarios(files, options.scenarios ?? []),
    ...checkCapabilities(files, options.platforms ?? []),
  ];

  return { ok: problems.length === 0, problems };
}

/**
 * The two ways a `capabilities.ts` declaration can name a token that typechecks but is not
 * actually available: a **reserved** `twitch:*` name (in the union so a stored bundle does not
 * predate it, but with no namespace yet), or a `twitch:*` name on a goof that did not pick
 * Twitch as its platform. Both are a repair round, not a compile error — the token is a valid
 * `GoofCapability` string.
 */
function checkCapabilities(
  files: GoofBundleFiles,
  platforms: readonly PlatformId[]
): ValidationProblem[] {
  const declared = declaredCapabilityTokens(files);
  const problems: ValidationProblem[] = [];

  for (const token of declared) {
    if ((RESERVED_CAPABILITIES as readonly string[]).includes(token)) {
      problems.push({
        file: BUNDLE_CAPABILITIES,
        line: 0,
        message:
          `\`${token}\` is a reserved capability with nothing behind it yet — there is no ` +
          `\`goof.${token.replace(":", ".")}\` to call. Drop it.`,
      });
      continue;
    }
    if (token.startsWith("twitch:") && !platforms.includes("twitch")) {
      problems.push({
        file: BUNDLE_CAPABILITIES,
        line: 0,
        message:
          `\`${token}\` is a Twitch capability, but this goof did not pick Twitch as its ` +
          `platform, so \`goof.twitch\` is not available. Drop it.`,
      });
    }
  }

  return problems;
}

/** The bare string tokens in the `capabilities` array literal, comments stripped. */
function declaredCapabilityTokens(files: GoofBundleFiles): string[] {
  const source = files[BUNDLE_CAPABILITIES] ?? "";
  const literal = /capabilities[^=]*=\s*\[([^\]]*)\]/s.exec(source);
  if (literal === null) return [];
  const body = literal[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return [...body.matchAll(/["'`]([^"'`]+)["'`]/g)].map((match) => match[1]);
}

/**
 * The two things only an approved scenario set can check.
 *
 * Everything else here asks whether the bundle is well-formed. These two ask whether it is the
 * bundle that was agreed to — which is a question that did not exist before there were
 * sentences to agree to, and is the reason they exist at all.
 *
 * Static, and deliberately so: they run in the same free pass as the lint bans, before a
 * process is spawned to execute anything.
 *
 * **The sentence-to-case-name check is no longer one of them**, and moving it out was not
 * tidying. The test file is written by its own call before the first round and handed to every
 * round as fixed input, so a name this pass could object to is one no round is able to fix:
 * the check would fail identically three times and burn the whole budget arguing with input
 * the model cannot reach. It belongs to the call that writes the names —
 * `missingScenarioCases` in `tests.ts`, which asks again once and reports what is still
 * missing before a round is spent.
 */
function checkScenarios(files: GoofBundleFiles, scenarios: Scenario[]): ValidationProblem[] {
  if (scenarios.length === 0) return [];

  const problems: ValidationProblem[] = [];
  const tests = files[BUNDLE_TEST];

  /**
   * **This is what makes tests non-optional**, and only for a bundle built from scenarios.
   * A bundle with no tests is reported clean by the runner, which is indistinguishable from
   * one whose tests passed — tolerable when nothing had promised anything, and not tolerable
   * once a streamer has approved five sentences describing what it does.
   *
   * An invariant rather than a real check now that the file arrives as fixed input: the
   * pipeline writes it before round one and injects it into every answer. What it still
   * catches is a caller that handed the loop no tests at all.
   */
  if (tests === undefined || tests.trim().length === 0) {
    problems.push({
      file: BUNDLE_TEST,
      line: 0,
      message:
        `The streamer approved ${scenarios.length} sentences describing this goof, so this` +
        ` file is required: one case per sentence, named with the sentence exactly.`,
    });
  }

  /**
   * The near miss, made mechanical.
   *
   * Spotlight announced every pick in its streamer's channel, under their own account, and
   * nobody noticed until the streamer asked why it was talking for them — the missing scenario
   * was the only one where the goof acted outward. A declaration of `chat:send` against a set
   * of sentences where nothing is outward is that bug exactly, and it is now a repair round.
   *
   * Read out of the array literal rather than off the whole file, and comments stripped from
   * inside it. Spotlight is the reason: its manifest carries a paragraph about *why* it does
   * not declare `chat:send`, and a substring search over the source flagged the explanation as
   * the thing it explains.
   */
  if (declaresChatSend(files) && !scenarios.some((scenario) => scenario.outward)) {
    problems.push({
      file: BUNDLE_CAPABILITIES,
      line: 0,
      message:
        "This declares `chat:send`, which posts in the streamer's channel under their own" +
        " account, but no approved sentence says the goof posts anything. Do what the" +
        " sentences say and drop the capability.",
    });
  }

  return problems;
}

/**
 * Whether the manifest actually lists `chat:send`, as opposed to mentioning it.
 *
 * The declaration is one array literal — the shape and type checks above have established
 * that much — so the body of the literal is the only place worth looking, with comments
 * stripped out of it. Nothing here parses TypeScript: this runs on every round of every
 * generation, and a full parse to answer one yes/no question is a lot of machinery to keep
 * correct for a file whose whole content is a list of strings.
 */
function declaresChatSend(files: GoofBundleFiles): boolean {
  const source = files[BUNDLE_CAPABILITIES] ?? "";
  const literal = /capabilities[^=]*=\s*\[([^\]]*)\]/s.exec(source);
  if (literal === null) return false;

  const declared = literal[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return declared.includes("chat:send");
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

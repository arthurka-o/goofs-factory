/**
 * Everything that must be true of a bundle before it is worth running, in one pass — a validator
 * that stops at the first failing stage spends a whole repair round teaching the model one problem
 * at a time. The exception is the shape check, which does gate: typechecking a bundle with no
 * `state.ts` produces a page of unresolved-import noise about a file the model knows it did not write.
 */
import { BUNDLE_CAPABILITIES, BUNDLE_TEST, RESERVED_CAPABILITIES, checkBundleShape } from "@goofs/goof-sdk";
import type { BundleFiles, Check, PlatformId, Problem, Scenario } from "./ports";
import { lintBundle } from "./lint";
import { typecheckBundle } from "./typecheck";
import { registeredIntegrations } from "./surface";

export function createCheck(): Check {
  return (files, { scenarios, platforms }) => {
    const shape = checkBundleShape(files).map((p) => ({ file: p.file ?? "", line: 0, message: p.message }));
    if (shape.length > 0) return shape;

    const declared = declaredCapabilities(files);
    return [
      ...lintBundle(files),
      ...typecheckBundle(files, platforms),
      ...checkScenarios(files[BUNDLE_TEST], scenarios, declared),
      ...checkCapabilities(declared, platforms),
    ];
  };
}

/**
 * The two things only an approved scenario set can check: everything else here asks whether a bundle
 * is well-formed, these ask whether it is the bundle that was agreed to.
 */
function checkScenarios(tests: string | undefined, scenarios: Scenario[], declared: string[]): Problem[] {
  if (scenarios.length === 0) return [];
  const problems: Problem[] = [];

  // What makes tests non-optional, and only for a bundle built from sentences: a bundle with no
  // tests is reported clean by the runner, which is indistinguishable from one whose tests passed.
  if (tests === undefined || tests.trim().length === 0) {
    problems.push({
      file: BUNDLE_TEST,
      line: 0,
      message:
        `The streamer approved ${scenarios.length} sentence${scenarios.length === 1 ? "" : "s"}` +
        ` describing this goof, so this file is required: one case per sentence, named with the sentence exactly.`,
    });
  }

  // The near miss, made mechanical: spotlight announced every pick in its streamer's channel, under
  // their own account, and nobody noticed until the streamer asked why it was talking for them.
  if (declared.includes("chat:send") && !scenarios.some((scenario) => scenario.outward)) {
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
 * The two ways a `capabilities.ts` declaration can name a token that typechecks but is not actually
 * available: a reserved name with no namespace behind it yet, or a token belonging to a registered
 * integration this goof did not pick. Both are a repair round, not a compile error — the token is a
 * `GoofCapability` string.
 */
function checkCapabilities(declared: string[], platforms: readonly PlatformId[]): Problem[] {
  const problems: Problem[] = [];
  const registered = registeredIntegrations();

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
    const abi = registered.find((candidate) => token.startsWith(`${candidate.id}:`));
    if (abi !== undefined && !platforms.includes(abi.id as PlatformId)) {
      problems.push({
        file: BUNDLE_CAPABILITIES,
        line: 0,
        message:
          `\`${token}\` is a ${abi.label} capability, but this goof did not pick ${abi.label} as its ` +
          `platform, so \`goof.${abi.id}\` is not available. Drop it.`,
      });
    }
  }

  return problems;
}

/**
 * The bare string tokens in the `capabilities` array literal, comments stripped. Read out of the
 * literal rather than off the whole file: spotlight's manifest carries a paragraph about *why* it
 * does not declare `chat:send`, and a substring search flagged the explanation as the thing it
 * explains. No parse — this runs on every round, over a file that is only a list of strings.
 */
function declaredCapabilities(files: BundleFiles): string[] {
  const literal = /capabilities[^=]*=\s*\[([^\]]*)\]/s.exec(files[BUNDLE_CAPABILITIES] ?? "");
  if (literal === null) return [];
  const body = literal[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return [...body.matchAll(/["'`]([^"'`]+)["'`]/g)].map((match) => match[1]);
}

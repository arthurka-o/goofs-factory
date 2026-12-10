/**
 * Shape check gates and returns early; the other checks collect all problems.
 * Typechecking a bundle with no `state.ts` floods output with unresolved-import errors.
 */
import { BUNDLE_TEST, checkBundleShape } from "@goofs/goof-sdk";
import type { Check, Problem, Scenario } from "./ports";
import { lintBundle } from "./lint";
import { publicCall, typecheckBundle, UNTYPED_CONTEXT, type PublicCall } from "./typecheck";
import { registeredDrivers } from "./surface";

export function createCheck(): Check {
  return (files, { scenarios, picked }) => {
    const shape = checkBundleShape(files).map((p) => ({ file: p.file ?? "", line: 0, message: p.message }));
    if (shape.length > 0) return shape;

    const { problems, program } = typecheckBundle(files, picked);
    return [
      ...lintBundle(files),
      ...problems,
      ...checkScenarios(files[BUNDLE_TEST], scenarios, publicCall(program, registeredDrivers())),
    ];
  };
}

/**
 * What only the approved sentences can settle: a bundle with no outward sentence may not call a
 * function that acts in public, and a bundle built from sentences must carry a case for each.
 */
function checkScenarios(
  tests: string | undefined,
  scenarios: Scenario[],
  call: PublicCall | null
): Problem[] {
  const problems: Problem[] = [];

  // The near miss, made mechanical: spotlight announced every pick in its streamer's channel, under
  // their own account, and nobody noticed until the streamer asked why it was talking for them.
  if (call !== null) {
    // An untyped context hides every call the bundle makes, so it is reported whatever the sentences say.
    const unlicensed = scenarios.length > 0 && !scenarios.some((scenario) => scenario.outward);
    if (call.message === UNTYPED_CONTEXT || unlicensed) problems.push(call);
  }

  if (scenarios.length === 0) return problems;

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

  return problems;
}

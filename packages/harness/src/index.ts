export * from "./api";
/**
 * The ports the harness is driven through, and the usage sum that keeps a multi-call turn's
 * cost honest. `addUsage` stays exported because it is the one implementation of "add up what
 * several calls cost" — a second copy of that arithmetic is a second thing to get wrong.
 */
export {
  addUsage,
  type BundleFiles,
  type Caps,
  type ChatRequest,
  type CompleteRequest,
  type Emit,
  type Model,
  type Reasoning,
  type RunTests,
  type StopReason,
  type Tool,
  type WorkedExample,
} from "./ports";
export { CAPS } from "./caps";
export { formatProblems } from "./problems";
export { bundleSchema, scenariosSchema, testsSchema, triageSchema } from "./schemas";
export { createModel, AnswerUnusableError } from "./model";
/** The banned-API lint on its own: the loader runs it before it compiles anything. */
export { lintBundle } from "./lint";
export { deriveSurface, registerIntegrations, registeredIntegrations, type SurfaceSlots } from "./surface";
export {
  formatExample,
  formatScenarios,
  renderPrompt,
  type PromptName,
  type PromptSlots,
} from "./prompts";
export { runStage, type StageContext, type StageSpec, type StageResult } from "./stage";

import type { Harness, HarnessDeps } from "./api";
import { createBuild, createChangelog } from "./build";
import { createSession } from "./session";

/** Wires the mechanisms to the ports. The only place the harness is assembled. */
export function createHarness(deps: HarnessDeps): Harness {
  return {
    build: createBuild(deps),
    open: createSession(deps),
    changelog: createChangelog(deps),
  };
}

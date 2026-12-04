export * from "./api";
export * from "./ports";
export * from "./caps";
export * from "./problems";
export * from "./schemas";

export { createModel, AnswerUnusableError } from "./model";
export { createCheck } from "./checks";
/** The banned-API lint on its own: the loader runs it before it compiles anything. */
export { lintBundle } from "./lint";
export { createWorkspace, type Workspace, type WorkspaceInput } from "./tools";
export { deriveSurface, type SurfaceSlots } from "./surface";
export {
  formatExample,
  formatFiles,
  formatProblemList,
  formatScenarios,
  formatSessionStart,
  renderPrompt,
  type PromptName,
  type PromptSlots,
} from "./prompts";
export { runStage, type StageContext, type StageSpec, type StageResult } from "./stage";
export { createBuild, createChangelog } from "./build";
export { createSession } from "./session";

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

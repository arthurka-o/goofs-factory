export type { BuildInput, BuildResult, Harness, SessionInput, TurnResult } from "./api";
export {
  type BundleFiles,
  type Emit,
  type Model,
  type RunTests,
  type WorkedExample,
} from "./ports";
export { CAPS } from "./caps";
export { formatProblems } from "./problems";
export { bundleSchema, scenariosSchema, testsSchema, triageSchema } from "./schemas";
export { createModel } from "./model";
export { readBrandPalette, type IconPalette } from "./palette";
export { searchIcons, type IconRef, type IconStock } from "./stock";
/** The banned-API lint on its own: the loader runs it before it compiles anything. */
export { lintBundle } from "./lint";
export { deriveSurface, registerDrivers, registeredDrivers } from "./surface";
export {
  formatExample,
  formatScenarios,
  renderPrompt,
  type PromptName,
  type PromptSlots,
} from "./prompts";
export { runStage } from "./stage";

import type { Harness, HarnessDeps } from "./api";
import { createBuild, createChangelog } from "./build";
import { createIcon } from "./icon";
import { createSession } from "./session";

/** Wires the mechanisms to the ports. The only place the harness is assembled. */
export function createHarness(deps: HarnessDeps): Harness {
  return {
    build: createBuild(deps),
    open: createSession(deps),
    changelog: createChangelog(deps),
    icon: createIcon(deps),
  };
}

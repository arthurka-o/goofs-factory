import type { Phase, PhaseDeps, PhaseInput, PhaseResult } from "./index";

/**
 * Build — the bundle.
 *
 * One shot, and no tools. There is nothing to discover: the tests and the document are
 * the whole specification.
 *
 * Why one shot rather than a tool loop: a tool call's arguments are part of the
 * assistant message, and that message is in the history and is re-sent on every later
 * step. Writing the bundle through a tool call would put the bundle — the biggest
 * thing in the conversation — into the context permanently. One-shot emits it as the
 * final answer, and it never enters any context, because there is no step after it.
 *
 * A retry after a failed build is a fresh call, not a continued conversation: the
 * failure report and nothing else.
 *
 * Carries: the detailed document, the test file, the narrowed catalogue.
 * Produces: the bundle. The harness then runs the tests itself.
 */
export function createBuildPhase(deps: PhaseDeps): Phase {
  void deps;
  return {
    name: "build",
    shape: "one-shot",
    tools: {},
    async run(input: PhaseInput): Promise<PhaseResult> {
      void input;
      throw new Error("not implemented");
    },
  };
}

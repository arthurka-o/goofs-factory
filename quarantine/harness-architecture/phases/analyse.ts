import type { Phase, PhaseDeps, PhaseInput, PhaseResult } from "./index";

/**
 * Analyse — what is wrong.
 *
 * One shot, and it carries everything: the code, the tests, the document, and the
 * failures. The prompt says how to go from step to step, and the steps are in this
 * order:
 *
 *   1. The code. Does the bundle fail to do what the test says?
 *   2. The test. Does the code do what the test says and it still fails? Or does the
 *      test assert something the document never promised?
 *   3. The document. Do the tests and the code both contradict the document?
 *
 * The first step that explains the failure is the answer. Each step is conditional on
 * the previous one not explaining it.
 *
 * The document is last because it is the thing the streamer approved — changing it is
 * a conversation, not a repair. The answer decides what happens next: the code is
 * wrong and the build is retried; the test is wrong and the change goes through the
 * gate; the document is wrong and the streamer is told.
 *
 * This is in V1.
 */
export function createAnalysePhase(deps: PhaseDeps): Phase {
  void deps;
  return {
    name: "analyse",
    shape: "one-shot",
    tools: {},
    async run(input: PhaseInput): Promise<PhaseResult> {
      void input;
      throw new Error("not implemented");
    },
  };
}

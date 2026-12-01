import type { Phase, PhaseDeps, PhaseInput, PhaseResult } from "./index";

/**
 * Write the tests — the document becomes an executable specification.
 *
 * One shot, and no tools: the model writes the whole file in one go, and there is
 * nothing to discover on the way.
 *
 * Carries: the detailed document, the contract surface, the fake API, the testing
 * surface. The tests are written against the same contract surface the bundle is
 * written against — one surface, two callers — so a test that passes is a test the
 * thing that ships passes.
 *
 * The tests run with the vendor calls replaced and nothing else: the real chat, TTS
 * and LLM code runs, and the call it would make to the vendor is answered by a
 * recorded response. They never touch the network and never need a credential.
 *
 * Produces: the test file, and the behaviour list — the sentences the streamer reads.
 */
export function createTestsPhase(deps: PhaseDeps): Phase {
  void deps;
  return {
    name: "tests",
    shape: "one-shot",
    tools: {},
    async run(input: PhaseInput): Promise<PhaseResult> {
      void input;
      throw new Error("not implemented");
    },
  };
}

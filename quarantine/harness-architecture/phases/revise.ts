import type { Phase, PhaseDeps, PhaseInput, PhaseResult } from "./index";

/**
 * Revise — change a goof that already exists.
 *
 * A tool loop, because the model has never seen the existing bundle: it has to be read
 * into the context before it can be changed. That is why `read_file` earns its place
 * here and is redundant in the build.
 *
 * `edit_file` patches rather than rewrites: the patch's new text is the only part of
 * the file that enters the context, and a full-file rewrite puts the whole file there.
 *
 * The conversation continues while the prefix cache is warm. Once it is cold, the
 * revision starts fresh with the artifacts — the detailed document, the behaviour list
 * and the bundle — because a cold continuation re-sends the whole conversation at full
 * price, and the artifacts are the compaction.
 *
 * A revision cannot narrow the catalogue the way the build does: the request may name
 * an integration the document never mentioned. So the revision carries the wider list,
 * or pulls capabilities on demand.
 *
 * Tools: read_file, edit_file, run_tests, edit_tests (gated), submit_version.
 */
export function createRevisePhase(deps: PhaseDeps): Phase {
  void deps;
  return {
    name: "revise",
    shape: "loop",
    tools: {},
    async run(input: PhaseInput): Promise<PhaseResult> {
      void input;
      throw new Error("not implemented");
    },
  };
}

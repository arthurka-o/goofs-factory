import type { Phase, PhaseDeps, PhaseInput, PhaseResult } from "./index";

/**
 * Brainstorm — the streamer's idea becomes a document.
 *
 * The only conversational phase. The model carries the whole capability catalogue,
 * because this is where "can we do that at all?" is decided, and it can only propose
 * what we can do because it can see what we have. A streamer asking for YouTube chat
 * is told during the brainstorm, for free.
 *
 * The model writes a new version of the document when it has a materially better one,
 * and the artifacts column shows the current one. The streamer never edits it — they
 * read it, and correct it through the chat.
 *
 * Carries: the conversation, the whole catalogue, the policies.
 * Produces: a document version.
 * Tools: update_document.
 */
export function createBrainstormPhase(deps: PhaseDeps): Phase {
  void deps;
  return {
    name: "brainstorm",
    shape: "conversation",
    tools: {},
    async run(input: PhaseInput): Promise<PhaseResult> {
      void input;
      throw new Error("not implemented");
    },
  };
}

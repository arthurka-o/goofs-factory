import type { LlmAnswerUnusableError, LlmProvider, ReasoningEffort } from "@goofs/llm";
import type { GoofBundleFiles, PlatformId } from "@goofs/goof-sdk";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import {
  BUNDLE_REASONING,
  MAX_BUNDLE_OUTPUT_TOKENS,
  MAX_EDIT_OUTPUT_TOKENS,
  bundleAnswerToFiles,
  bundleSchema,
  editAnswerSchema,
  normalizeCaveats,
} from "./generate";
import type { GeneratedBundle } from "./generate";
import {
  buildEditRevisePrompt,
  buildRevisePrompt,
  buildSystemPrompt,
  type WorkedExample,
} from "./prompt";
import type { CallShape } from "./prompt";
import { answerAgainFor, withOneRetry } from "./retry";
import { runAgent, type ToolCallRow, type ToolResultRow } from "./agent";
import { makeEditFileTool, type CodegenTool } from "./tools";
import { startEditSession } from "./replace";

/**
 * Step 13 — the first round of a revision.
 *
 * **Not** `repairBundle`, and the difference is only in where "what is wrong" comes from: a
 * repair is fed `ValidationProblem[]` and a revision has none, because the bundle works and
 * the streamer just wants it different. That reasoning says nothing about the round's
 * *answer* shape, and conflating the two is what kept this call v1-shaped.
 *
 * Under v2 it is the same shape as an edit-based repair round: a working copy seeded from
 * the running version, `edit_file` to change it, and a `submit_answer` carrying only
 * `caveats`. The v1 whole-bundle answer is still what a caller with no tools gets.
 *
 * The tests are fixed input here as everywhere — shown, not answerable — but for a revision
 * they are the *rewritten* file from `reviseTests`, not the frozen original.
 */
export interface ReviseOptions {
  provider: LlmProvider;
  /** Overrides `BUNDLE_REASONING` for this round. A measurement lever, as on `generateBundle`. */
  reasoning?: ReasoningEffort;
  onRetry?: (err: LlmAnswerUnusableError) => void;
  example: WorkedExample;
  /** The living description on the definition. */
  description: string;
  /** The platform(s) the goof targets. */
  platforms?: readonly PlatformId[];
  /** The streamer's feedback, verbatim. */
  feedback: string;
  /** The sentences the running version was built against. */
  previousScenarios: Scenario[];
  /** Those sentences with the streamer's change merged in. */
  scenarios: Scenario[];
  /** The bundle as it runs now. `logic.test.ts` is stripped before it is shown. */
  files: GoofBundleFiles;
  /** The rewritten `logic.test.ts` from `reviseTests`, shown as fixed input and put back verbatim. */
  tests: string;
  /**
   * The running version's name, carried through on the v2 path.
   *
   * The whole-bundle answer had a `name` field, and `1c10eb4` took it away: an edit-shaped
   * round answers `{caveats}` only, because a field a rewrite can travel through is the thing
   * that lets a round rewrite a file it was not asked about. So the name arrives as input
   * instead — and it is a **better** source for it than the model was. `storeGoofVersion`
   * already takes the name from the definition row, so a round that answered a fresh name
   * had its rename discarded on store and only ever showed in the job view.
   */
  name?: string;
  /** The running version's summary, for the same reason as {@link ReviseOptions.name}. */
  summary?: string;
  /** v2 only: tools the model can call. */
  tools?: CodegenTool[];
  /** v2 only: lifecycle events for the dashboard. */
  onToolEvent?: (row: ToolCallRow | ToolResultRow) => void;
}

export async function reviseBundle(options: ReviseOptions): Promise<GeneratedBundle> {
  return withOneRetry((correction) => reviseBundleOnce(options, correction), {
    correction: answerAgainFor((options.tools?.length ?? 0) > 0),
    onRetry: options.onRetry,
  });
}

async function reviseBundleOnce(
  options: ReviseOptions,
  correction: string
): Promise<GeneratedBundle> {
  // A revise is round one of a fresh pipeline run, so the worked example is the same
  // teacher it would be for a generation. The pipeline threads `"bundleFirst"`; defaulting
  // to it here keeps a caller that does not pass one behaving the same way it always has.
  const system = buildSystemPrompt(options.example, options.platforms, "bundleFirst" as CallShape);
  const useV2 = (options.tools?.length ?? 0) > 0;

  if (useV2) {
    const session = startEditSession(options.files);
    const result = await runAgent({
      provider: options.provider,
      system,
      prompt: buildEditRevisePrompt(
        options.description,
        options.feedback,
        options.previousScenarios,
        options.scenarios,
        options.files,
        options.tests
      ),
      schema: editAnswerSchema,
      // The edit ceiling, not the bundle's — a revision's first round is the round most likely
      // to be a long one, and it is the one carrying the streamer's request. See
      // `MAX_EDIT_OUTPUT_TOKENS`.
      maxOutputTokens: MAX_EDIT_OUTPUT_TOKENS,
      reasoning: options.reasoning ?? BUNDLE_REASONING,
      tools: [...(options.tools ?? []), makeEditFileTool(session)],
      ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
    });

    return {
      name: options.name ?? "Untitled goof",
      summary: options.summary ?? "",
      files: { ...session.files, ...(options.tests ? { [BUNDLE_TEST]: options.tests } : {}) },
      caveats: normalizeCaveats(result.object.caveats),
      usage: result.usage,
    };
  }

  const prompt =
    buildRevisePrompt(
      options.description,
      options.feedback,
      options.previousScenarios,
      options.scenarios,
      options.files,
      options.tests
    ) + correction;

  const result = await options.provider.generateObject({
    system,
    prompt,
    schema: bundleSchema,
    maxOutputTokens: MAX_BUNDLE_OUTPUT_TOKENS,
    reasoning: options.reasoning ?? BUNDLE_REASONING,
  });

  return {
    name: result.object.name,
    summary: result.object.summary,
    files: bundleAnswerToFiles(result.object, options.tests),
    caveats: normalizeCaveats(result.object.caveats),
    usage: result.usage,
  };
}

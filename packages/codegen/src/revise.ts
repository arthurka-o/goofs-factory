import type { LlmAnswerUnusableError, LlmProvider, ReasoningEffort } from "@goofs/llm";
import type { GoofBundleFiles, PlatformId } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import {
  BUNDLE_REASONING,
  MAX_BUNDLE_OUTPUT_TOKENS,
  bundleAnswerToFiles,
  bundleSchema,
  normalizeCaveats,
} from "./generate";
import type { GeneratedBundle } from "./generate";
import { buildRevisePrompt, buildSystemPrompt, type WorkedExample } from "./prompt";
import type { CallShape } from "./prompt";
import { ANSWER_AGAIN, withOneRetry } from "./retry";
import { runAgent, type ToolCallRow, type ToolResultRow } from "./agent";
import type { CodegenTool } from "./tools";

/**
 * Step 13 — the first round of a revision.
 *
 * The same call shape and the same answer schema as `generateBundle` / `repairBundle`
 * (`packages/codegen/src/generate.ts`): a revision is still "here is a bundle, produce the
 * next one". What differs is only the user turn — `buildRevisePrompt` starts from the running
 * files, shows the streamer's feedback and the scenario diff, and forbids touching anything
 * the change did not ask for.
 *
 * It is deliberately **not** `repairBundle`. A repair is fed `ValidationProblem[]` — a list of
 * things that are wrong — and a revision has none: the bundle works, the streamer just wants it
 * different. Rounds *after* this one, when a revision fails to validate or fails a test, are
 * ordinary repairs; this call only ever runs as round one.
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
  /** v2 only: tools the model can call. */
  tools?: CodegenTool[];
  /** v2 only: lifecycle events for the dashboard. */
  onToolEvent?: (row: ToolCallRow | ToolResultRow) => void;
}

const ANSWER_AGAIN_BUNDLE = `${ANSWER_AGAIN} Keep every file as short as it can be and still be correct.`;

export async function reviseBundle(options: ReviseOptions): Promise<GeneratedBundle> {
  return withOneRetry((correction) => reviseBundleOnce(options, correction), {
    correction: ANSWER_AGAIN_BUNDLE,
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
  const prompt =
    buildRevisePrompt(
      options.description,
      options.feedback,
      options.previousScenarios,
      options.scenarios,
      options.files,
      options.tests
    ) + correction;
  const useV2 = (options.tools?.length ?? 0) > 0;

  const result = useV2
    ? await runAgent({
        provider: options.provider,
        system,
        prompt,
        schema: bundleSchema,
        maxOutputTokens: MAX_BUNDLE_OUTPUT_TOKENS,
        reasoning: options.reasoning ?? BUNDLE_REASONING,
        tools: options.tools ?? [],
        ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
      })
    : await options.provider.generateObject({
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

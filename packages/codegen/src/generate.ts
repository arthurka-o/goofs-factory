import { z } from "zod";
import type { LlmAnswerUnusableError, LlmProvider, LlmUsage, ReasoningEffort } from "@goofs/llm";
import { answerAgainFor, withOneRetry } from "./retry";
import {
  BUNDLE_CAPABILITIES,
  BUNDLE_CONTROLS,
  BUNDLE_ENTRY,
  BUNDLE_STATE,
  BUNDLE_TEST,
  BUNDLE_VIEW,
  type GoofBundleFiles,
  type PlatformId,
} from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import {
  buildEditRepairPrompt,
  buildGenerationPrompt,
  buildRepairPrompt,
  buildSystemPrompt,
  type CallShape,
  type WorkedExample,
} from "./prompt";
import type { ValidationProblem } from "./validate";
import { runAgent, type ToolCallRow, type ToolResultRow } from "./agent";
import { makeEditFileTool, type CodegenTool } from "./tools";
import { startEditSession } from "./replace";

/**
 * One model call, in or out.
 *
 * The bundle comes back as a fixed set of named string fields rather than as a map of
 * filename to contents. A map is the shape this obviously wants and it is the wrong one: the
 * file set is *closed* — the loader synthesizes its entry against exactly these names — so an
 * open map only buys the model the freedom to invent `helpers.ts` and fail the shape check
 * for it. Fixed fields make the file set unforgeable by construction.
 *
 * It also matters that these are all required and all flat. Optional fields and nesting are
 * where OpenAI-compatible vendors stop being compatible: some constrain decoding to the
 * schema, others get the schema in a system prompt and answer with well-formed JSON of the
 * wrong shape. The most conservative shape available is the one worth spending here, since
 * every generation and every repair round goes through it.
 */
export const bundleSchema = z.object({
  name: z.string().describe("A short name for this goof, in the streamer's own terms."),
  summary: z
    .string()
    .describe("One sentence describing what it does, for the streamer to recognise it by."),
  state: z.string().describe(`The contents of ${BUNDLE_STATE}.`),
  controls: z.string().describe(`The contents of ${BUNDLE_CONTROLS}.`),
  logic: z.string().describe(`The contents of ${BUNDLE_ENTRY}.`),
  capabilities: z.string().describe(`The contents of ${BUNDLE_CAPABILITIES}.`),
  view: z
    .string()
    .describe(
      `The contents of ${BUNDLE_VIEW}, or an empty string for a goof with no overlay presence.`
    ),
  /**
   * Required rather than optional for the same reason every other field here is: some
   * OpenAI-compatible vendors get worse, not more lenient, about an absent key. Empty is how
   * "nothing to disclose" is said, exactly like `changelogSchema.lines`.
   */
  caveats: z
    .array(z.string())
    .describe(
      "Anything the request asked for that this bundle does not actually do — not a code" +
        " detail, said the way you would say it to the streamer. Write one whenever what you" +
        " built falls short of what was asked, even if the bundle validates and every test" +
        " passes: a test passing means the bundle does what its own test checks, not that the" +
        " test checked the thing that was hardest to build. If the platform has no way to do" +
        " part of this at all, say what you did instead in its place. Empty only when every" +
        " part of the request is fully met, not merely when nothing crashed."
    ),
});

/**
 * **`${BUNDLE_TEST}` is deliberately not a field here, and that absence is a mechanism.**
 *
 * It used to be one, which made the round that wrote the implementation the same round that
 * wrote its acceptance criteria — and a model doing both writes tests its own code passes. The
 * file now comes from its own earlier call (`tests.ts`) and arrives here as input. Giving the
 * answer nowhere to put it is what makes "a repair round may not edit the tests" structural
 * instead of an instruction: a round told its test is failing cannot weaken the test, because
 * there is no channel to return a different one through.
 */

export interface GeneratedBundle {
  name: string;
  summary: string;
  files: GoofBundleFiles;
  /** See `bundleSchema.caveats`. Trimmed and stripped of empties; empty array means none. */
  caveats: string[];
  usage: LlmUsage;
}

/** Shared by every call site that turns a `bundleSchema` answer into a `GeneratedBundle`. */
export function normalizeCaveats(caveats: string[]): string[] {
  return caveats.map((line) => line.trim()).filter((line) => line.length > 0);
}

/**
 * Code arriving inside a JSON string field is *sometimes* fenced anyway, because a model that
 * has spent its whole life wrapping code in backticks does not stop for a schema. Stripping
 * it costs three lines; not stripping it costs a repair round on a file whose first line is
 * "```ts", which is a syntax error that teaches the model nothing.
 */
export function stripFence(source: string): string {
  const fenced = /^\s*```(?:[a-zA-Z]*)\n([\s\S]*?)\n?```\s*$/.exec(source);
  return (fenced ? fenced[1] : source).trim();
}

export function bundleAnswerToFiles(
  answer: z.infer<typeof bundleSchema>,
  tests: string
): GoofBundleFiles {
  const files: GoofBundleFiles = {
    [BUNDLE_STATE]: stripFence(answer.state),
    [BUNDLE_CONTROLS]: stripFence(answer.controls),
    [BUNDLE_ENTRY]: stripFence(answer.logic),
    [BUNDLE_CAPABILITIES]: stripFence(answer.capabilities),
  };
  const view = stripFence(answer.view);
  // An empty string means "no overlay", which is a legitimate goof. Writing the file anyway
  // would give the host an empty module to mount and the streamer a blank browser source.
  if (view.length > 0) files[BUNDLE_VIEW] = view;
  // Put back exactly as it was handed in, on every round. This is the only way this file can
  // reach a bundle: the model was shown it and did not write it.
  if (tests.trim().length > 0) files[BUNDLE_TEST] = tests.trim();
  return files;
}

/**
 * The ceiling on one round's answer.
 *
 * Set high on purpose. Observed rounds against `deepseek-v4-pro` have run from 8.6k to 30.0k
 * output tokens for the same five-file bundle, and a round that hits the ceiling does not come
 * back shorter — it comes back as unparseable JSON, costing the full round and buying nothing.
 * So this exists to bound the pathological case, not to trim the ordinary one: without it a
 * `generateObject` call has no ceiling at all, which is the one shape of spend nothing here
 * could have caught.
 *
 * Output is where a generation's money actually is. The system half of the prompt is
 * byte-identical across every round and every generation, and a real vendor served 98% of it
 * from its prefix cache when measured — so the ~17k input per round bills at roughly a tenth
 * of face value, while every one of these tokens is fresh.
 */
export const MAX_BUNDLE_OUTPUT_TOKENS = 32_000;

/**
 * The output ceiling for a round that answers `{caveats}` and edits a working copy.
 *
 * A quarter of {@link MAX_BUNDLE_OUTPUT_TOKENS}, and the reasoning is not "trim the answer" —
 * the answer is a handful of strings. It is that **the ceiling is per call, and a v2 round's
 * call is the whole agent loop**: thinking, every `edit_file` argument, and the answer, all
 * against one budget. So a ceiling sized for a whole bundle is a ceiling the thinking can eat
 * before the model has made a single tool call, and the round then dies having done nothing.
 *
 * Measured on a failed revision (2026-09-29), both shapes, on `MiniMax-M3`: every failing
 * round landed on **exactly** 32,000 output tokens, or 64,000 for the retried pair, and the
 * ~119k characters those represent come out at 1.9 chars/token — prose, not code, which is
 * ~3.5. So the model was cut off mid-thought with no room left to act, and `submit_answer` was
 * never reached. Against the same prompt at 12k, a revise round that previously needed 36 tool
 * calls and failed to answer spent 5 and answered.
 *
 * Generous on purpose, within what the answer can need: thinking at `BUNDLE_REASONING` has
 * been seen at ~77% of a round's output, and an `edit_file` argument carries the old and new
 * text verbatim, so a round rewriting a function carries a few thousand tokens per call. 12k
 * covers several of those plus real thinking. It is one number, and it is the thing to move if
 * a round is ever truncated mid-edit — a truncated answer here is a wasted round, not a
 * warning, because the working copy is discarded when the round fails.
 */
export const MAX_EDIT_OUTPUT_TOKENS = 12_000;

/**
 * How hard a generation round thinks. Explicit rather than left to the vendor's default, so the
 * most expensive call in the system states what it is doing in one place.
 *
 * **`high`, and lowering it costs money rather than saving it.** One description
 * (`!fight` brawl, `--attempts 3`) generated at each setting against `deepseek-v4-pro`:
 *
 * | effort | rounds | output | thinking | wall | outcome |
 * |---|---|---|---|---|---|
 * | `high` | **1** | 9,128 | 6,990 (77%) | 140s | valid first time |
 * | `low` | 2 | 10,985 | 6,777 (62%) | 133s | valid, plus one crashed attempt |
 * | `none` | 3 | 6,443 | 0 | 81s | valid on the **last allowed round** |
 *
 * Thinking really is ~77% of a round's output, and output is ~90% of what a round costs — so
 * the saving looks enormous right up until you count rounds. Cheaper rounds are worse rounds,
 * and a worse round is another whole round: `low` spent *more* total output than `high` for
 * the same goof, and `none` needed three attempts to reach what `high` did in one.
 *
 * `none` does come out about 30% cheaper on this run. It is still the wrong default, because
 * it bought that by consuming the entire round budget — it converged on round three of three,
 * with no headroom. The failure it is trading toward is the most expensive outcome the pipeline
 * has: a run that burns every round and produces nothing, which bills in full and leaves the
 * streamer to type the description again. Paying 30% more per goof to stay one round clear of
 * that is the right side of the trade.
 *
 * The two gates went the other way — see `TRIAGE_REASONING` (none) and `DRAFT_REASONING` (low)
 * in `triage.ts`. The setting is per call site because the tasks differ: a gate answers once
 * and is scored on that answer, while a round is scored on whether it *converges*, and only
 * one of those gets a second chance to be wrong.
 *
 * One run per setting. Re-measure with `generate-goof --reasoning <none|low|high>` before
 * treating any of this as settled.
 */
export const BUNDLE_REASONING: ReasoningEffort = "high";

export interface GenerateOptions {
  provider: LlmProvider;
  /** Overrides `BUNDLE_REASONING` for this round. Exists so the effort can be measured. */
  reasoning?: ReasoningEffort;
  /**
   * Called when a round's answer was unusable and is being asked for once more.
   *
   * Reported rather than silent because the retry costs real money and hides a vendor
   * behaving badly — a run that quietly pays twice per round looks identical to one that pays
   * once, and the difference is the thing worth noticing.
   */
  onRetry?: (err: LlmAnswerUnusableError) => void;
  example: WorkedExample;
  description: string;
  /** The platform(s) the goof targets — selects the surface and the `start` signature. */
  platforms?: readonly PlatformId[];
  /** What the streamer approved, when there is anything. See `PipelineOptions.scenarios`. */
  scenarios?: Scenario[];
  /**
   * `logic.test.ts`, written before this call and not answerable by it.
   *
   * Shown to the round as the interface it must provide and the behaviour it must produce, and
   * put back into the answer's files verbatim. Empty only for a caller that generated without
   * writing tests first, which is no longer any caller the pipeline has.
   */
  tests?: string;
  /**
   * Which system-prompt shape this call is. Defaults to `"bundleFirst"` so a caller that
   * does not pass it still gets the worked example (the old behaviour); the pipeline thread
   * it explicitly to `"bundle"` for repair rounds and to `"tests"` for the tests call.
   */
  callShape?: CallShape;
  /**
   * v2 only: tools the model can call during the round. Empty (or undefined) routes through
   * the v1 one-shot `provider.generateObject` path; populated routes through the agent loop
   * in `agent.ts`. Today this is wired as `codegenTools` from the pipeline; left undefined
   * here so the v1 path is the default and a caller that wants v2 has to opt in.
   */
  tools?: CodegenTool[];
  /**
   * v2 only: lifecycle events for the agent loop. Forwarded to the caller so the run can
   * write `generation_events` rows for the dashboard's "model activity" timeline.
   */
  onToolEvent?: (row: ToolCallRow | ToolResultRow) => void;
}

/**
 * One immediate retry when the answer comes back unusable, and only one.
 *
 * Deliberately *inside* the call rather than left to the repair loop, because the two are not
 * the same thing. A repair round is for a bundle that was written and is wrong; this is for a
 * call that produced no bundle at all — a vendor hiccup, observed twice, converging on the very
 * next attempt both times. Charging that to the round budget would spend one of three rounds on
 * a transient, and the whole of `DEFAULT_MAX_ATTEMPTS` is an argument about not running out of
 * rounds one short of success.
 *
 * The same shape, and the same reasoning, as the retry `GoofContext.llm.generateObject` gives a
 * goof — the platform absorbing an off-shape answer rather than making its caller model it. It
 * is worth strictly more here, on a call that costs perhaps thirty times as much.
 *
 * Two failures is not a hiccup. That one is left to the loop, which records it as a billed
 * round and lets the run degrade in the ordinary way rather than by exception.
 */
export async function generateBundle(options: GenerateOptions): Promise<GeneratedBundle> {
  return withOneRetry((correction) => generateBundleOnce(options, correction), {
    // Round one always answers with the bundle, on either shape, so the correction is the
    // bundle one. `ANSWER_AGAIN_BUNDLE` and its rationale live in `retry.ts`.
    correction: answerAgainFor(false),
    onRetry: options.onRetry,
  });
}

async function generateBundleOnce(
  options: GenerateOptions,
  correction: string
): Promise<GeneratedBundle> {
  const system = buildSystemPrompt(
    options.example,
    options.platforms,
    options.callShape ?? "bundleFirst"
  );
  const prompt =
    buildGenerationPrompt(options.description, options.scenarios, options.tests) + correction;
  // v2 takes the agent loop when `tools` is non-empty; otherwise the v1 one-shot path.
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
    files: bundleAnswerToFiles(result.object, options.tests ?? ""),
    caveats: normalizeCaveats(result.object.caveats),
    usage: result.usage,
  };
}

export interface RepairOptions extends GenerateOptions {
  files: GoofBundleFiles;
  problems: ValidationProblem[];
  /**
   * Which system-prompt shape this call is. Defaults to `"bundle"` (a repair round after
   * the first). The pipeline threads it explicitly; a caller that does not pass one gets
   * the no-worked-example repair prompt, which is what most callers want.
   */
  callShape?: Exclude<CallShape, "tests" | "reviseTests">;
  /**
   * The bundle the previous round produced, in full.
   *
   * Needed because an edit-based round returns the **working copy** rather than an answer:
   * there is nowhere for the model to put the name and the summary, so they have to be carried
   * forward from here. A repair round does not rename a goof.
   */
  previous?: GeneratedBundle;
}

/**
 * A repair round is a fresh call, not a continued conversation.
 *
 * The alternative — appending each failed attempt to a message list — grows the context by a
 * whole bundle per round and carries every earlier wrong answer along with it, which is a
 * strange thing to pay for and a strange thing to condition on. A round only needs the
 * contract, the description, the current bundle, and what is wrong with it, and this way the
 * system half stays byte-identical and cacheable across every round.
 */
export async function repairBundle(options: RepairOptions): Promise<GeneratedBundle> {
  return withOneRetry((correction) => repairBundleOnce(options, correction), {
    // Chosen by the same `useV2` the round itself branches on. It used not to: the correction
    // was the v1 text for both shapes, so a v2 round whose step budget ran out was told to
    // "reply with the JSON object this schema describes" and "keep every file compact" — an
    // instruction to emit the whole bundle, which an edit-shaped round has no way to answer.
    // See `ANSWER_AGAIN_EDIT`.
    correction: answerAgainFor((options.tools?.length ?? 0) > 0),
    onRetry: options.onRetry,
  });
}

/**
 * The answer an edit-based round submits.
 *
 * **Just the caveats.** The files are the working copy — the round mutated them, and there is
 * nothing to send back. Keeping the schema to one field is the mechanism that stops the
 * round rewriting a file it was not asked about: there is no field to rewrite it *through*,
 * the same argument the bundle schema makes about `logic.test.ts`.
 *
 * Exported because two call shapes use it — a repair round and a revision's first round — and
 * a second copy of it is a second place for the argument above to go stale.
 *
 * `name` and `summary` come from the previous round, carried on `options.previous` (a repair)
 * or on `options.name` / `options.summary` (a revision, which has no previous round but does
 * have a running definition).
 */
export const editAnswerSchema = z.object({
  caveats: z
    .array(z.string())
    .describe(
      "Anything the request asked for that this bundle still does not do. Carry forward any " +
        "caveat from the previous round that is still true, and drop the ones you have now " +
        "fixed. Empty if the request is fully met — a caveat you leave out here is a claim " +
        "that nothing is missing."
    ),
});

async function repairBundleOnce(
  options: RepairOptions,
  correction: string
): Promise<GeneratedBundle> {
  const system = buildSystemPrompt(
    options.example,
    options.platforms,
    options.callShape ?? "bundle"
  );
  // v2 takes the agent loop when `tools` is non-empty; otherwise the v1 one-shot path.
  const useV2 = (options.tools?.length ?? 0) > 0;

  // -------------------------------------------------------------------------------------
  // The v2 repair shape. The round **edits a working copy** rather than answering with the
  // whole bundle again, which is the v1 habit wearing an agent loop.
  //
  // Two measured things motivate it, and they point the same way:
  //
  // - **Latency.** In a 73.7s generation, two thirds of the wall clock was `submit_answer` —
  //   the model emitting every file as tool-call arguments, at roughly 100-300 output tokens
  //   per second. A repair that emits one changed region instead of five whole files is the
  //   single largest lever on how long a streamer waits.
  // - **Safety.** A round that re-emits every file can rewrite one it was not asked to touch.
  //   That is not hypothetical: a round fixing a persistence problem in `logic.ts` also
  //   rewrote `view.tsx`, and the animation bug it introduced is why the picture was invisible
  //   for four of its five seconds. A working copy has no path from one file to another.
  //
  // `editFile` is on by default under v2 because the alternative — `GOOF_AGENT_LOOP=on` with
  // the old rewrite prompt — has never produced a better round, and the measurable cost of
  // the change is the thing worth testing. The v1 one-shot path below is untouched and still
  // reachable with no tools at all.
  // -------------------------------------------------------------------------------------
  if (useV2) {
    const session = startEditSession(options.files);
    const result = await runAgent({
      provider: options.provider,
      system,
      prompt: buildEditRepairPrompt(
        options.description,
        options.files,
        options.problems,
        options.scenarios,
        options.tests
      ),
      schema: editAnswerSchema,
      // Not the bundle ceiling: this call is the whole agent loop, so the budget has to cover
      // thinking and every `edit_file` argument as well as a one-field answer. See
      // `MAX_EDIT_OUTPUT_TOKENS` for what happens when it does not.
      maxOutputTokens: MAX_EDIT_OUTPUT_TOKENS,
      reasoning: options.reasoning ?? BUNDLE_REASONING,
      tools: [...(options.tools ?? []), makeEditFileTool(session)],
      ...(options.onToolEvent === undefined ? {} : { onToolEvent: options.onToolEvent }),
    });

    return {
      name: options.previous?.name ?? "Untitled goof",
      summary: options.previous?.summary ?? "",
      files: { ...session.files, ...(options.tests ? { [BUNDLE_TEST]: options.tests } : {}) },
      caveats: normalizeCaveats(result.object.caveats),
      usage: result.usage,
    };
  }

  const prompt =
    buildRepairPrompt(
      options.description,
      options.files,
      options.problems,
      options.scenarios,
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
    files: bundleAnswerToFiles(result.object, options.tests ?? ""),
    caveats: normalizeCaveats(result.object.caveats),
    usage: result.usage,
  };
}

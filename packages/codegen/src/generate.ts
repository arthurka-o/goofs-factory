import { z } from "zod";
import { LlmAnswerUnusableError, type LlmProvider, type LlmUsage, type ReasoningEffort } from "@goofs/llm";
import {
  BUNDLE_CAPABILITIES,
  BUNDLE_CONTROLS,
  BUNDLE_ENTRY,
  BUNDLE_STATE,
  BUNDLE_TEST,
  BUNDLE_VIEW,
  type GoofBundleFiles,
} from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import {
  buildGenerationPrompt,
  buildRepairPrompt,
  buildSystemPrompt,
  type WorkedExample,
} from "./prompt";
import type { ValidationProblem } from "./validate";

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
const bundleSchema = z.object({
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
   * The field that makes the dynamic gate reachable at all.
   *
   * Every other check in the pipeline is static, and the prompt has asked for this file since
   * tests landed — but a field the schema does not carry is a file the model has no way to
   * return, so `runTests` was handed bundles that never had tests and reported them clean.
   * Which is indistinguishable from a bundle whose tests passed.
   */
  tests: z
    .string()
    .describe(
      `The contents of ${BUNDLE_TEST}, or an empty string if this goof has no tests worth writing.`
    ),
});

export interface GeneratedBundle {
  name: string;
  summary: string;
  files: GoofBundleFiles;
  usage: LlmUsage;
}

/**
 * Code arriving inside a JSON string field is *sometimes* fenced anyway, because a model that
 * has spent its whole life wrapping code in backticks does not stop for a schema. Stripping
 * it costs three lines; not stripping it costs a repair round on a file whose first line is
 * "```ts", which is a syntax error that teaches the model nothing.
 */
function stripFence(source: string): string {
  const fenced = /^\s*```(?:[a-zA-Z]*)\n([\s\S]*?)\n?```\s*$/.exec(source);
  return (fenced ? fenced[1] : source).trim();
}

function toBundleFiles(answer: z.infer<typeof bundleSchema>): GoofBundleFiles {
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
  // Same rule, and the same reason: an empty `logic.test.ts` compiles to a module exporting
  // no cases, which the runner reports as a bundle that declared tests and shipped none.
  const tests = stripFence(answer.tests);
  if (tests.length > 0) files[BUNDLE_TEST] = tests;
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
  /** What the streamer approved, when there is anything. See `PipelineOptions.scenarios`. */
  scenarios?: Scenario[];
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
/**
 * Appended to the second attempt's prompt, never the first.
 *
 * The retry used to re-send a byte-identical prompt, which is asking the same question and
 * hoping for a different answer. This says what went wrong, which is the only mitigation the
 * vendor itself offers: DeepSeek documents that JSON mode "may occasionally return empty
 * content", says the team is still working on it, and recommends tightening the prompt and
 * keeping the output bounded rather than anything structural. There is no strict-schema mode to
 * switch on — this vendor supports `json_object` only, so constrained decoding is not available
 * to make the failure impossible.
 *
 * **Appended, so it lands after everything else.** The prompt's leading bytes are what the
 * vendor's prefix cache keys on and ~98% of a round's input is served from it; a correction
 * inserted anywhere earlier would invalidate that and make the retry cost full price on input
 * as well as output.
 */
const ANSWER_AGAIN =
  "\n\nYour previous answer could not be read as JSON. Reply with only the JSON object this" +
  " schema describes — no prose before or after it, no code fence, and nothing in a reasoning" +
  " field. Keep every file as short as it can be and still be correct.";

async function withOneRetry(
  call: (correction: string) => Promise<GeneratedBundle>,
  onRetry: GenerateOptions["onRetry"]
): Promise<GeneratedBundle> {
  try {
    return await call("");
  } catch (err) {
    if (!(err instanceof LlmAnswerUnusableError)) throw err;
    onRetry?.(err);
    return await call(ANSWER_AGAIN);
  }
}

export async function generateBundle(options: GenerateOptions): Promise<GeneratedBundle> {
  return withOneRetry((correction) => generateBundleOnce(options, correction), options.onRetry);
}

async function generateBundleOnce(
  options: GenerateOptions,
  correction: string
): Promise<GeneratedBundle> {
  const result = await options.provider.generateObject({
    system: buildSystemPrompt(options.example),
    prompt: buildGenerationPrompt(options.description, options.scenarios) + correction,
    schema: bundleSchema,
    maxOutputTokens: MAX_BUNDLE_OUTPUT_TOKENS,
    reasoning: options.reasoning ?? BUNDLE_REASONING,
  });

  return {
    name: result.object.name,
    summary: result.object.summary,
    files: toBundleFiles(result.object),
    usage: result.usage,
  };
}

export interface RepairOptions extends GenerateOptions {
  files: GoofBundleFiles;
  problems: ValidationProblem[];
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
  return withOneRetry((correction) => repairBundleOnce(options, correction), options.onRetry);
}

async function repairBundleOnce(
  options: RepairOptions,
  correction: string
): Promise<GeneratedBundle> {
  const result = await options.provider.generateObject({
    system: buildSystemPrompt(options.example),
    prompt:
      buildRepairPrompt(
        options.description,
        options.files,
        options.problems,
        options.scenarios
      ) + correction,
    schema: bundleSchema,
    maxOutputTokens: MAX_BUNDLE_OUTPUT_TOKENS,
    reasoning: options.reasoning ?? BUNDLE_REASONING,
  });

  return {
    name: result.object.name,
    summary: result.object.summary,
    files: toBundleFiles(result.object),
    usage: result.usage,
  };
}

import { z } from "zod";
import type { LlmProvider, LlmUsage } from "@goofs/llm";
import {
  BUNDLE_CAPABILITIES,
  BUNDLE_CONTROLS,
  BUNDLE_ENTRY,
  BUNDLE_STATE,
  BUNDLE_VIEW,
  type GoofBundleFiles,
} from "@goofs/goof-sdk";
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
  return files;
}

export interface GenerateOptions {
  provider: LlmProvider;
  example: WorkedExample;
  description: string;
}

export async function generateBundle(options: GenerateOptions): Promise<GeneratedBundle> {
  const result = await options.provider.generateObject({
    system: buildSystemPrompt(options.example),
    prompt: buildGenerationPrompt(options.description),
    schema: bundleSchema,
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
  const result = await options.provider.generateObject({
    system: buildSystemPrompt(options.example),
    prompt: buildRepairPrompt(options.description, options.files, options.problems),
    schema: bundleSchema,
  });

  return {
    name: result.object.name,
    summary: result.object.summary,
    files: toBundleFiles(result.object),
    usage: result.usage,
  };
}

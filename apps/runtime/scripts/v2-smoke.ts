/**
 * The v2 agent loop, in isolation. One real-vendor call that drives
 * `@goofs/codegen`'s `runAgent` directly — no `GenerationJobs`, no `generationRun`,
 * no tests, no compile, no DB. The point is to see the agent loop work end to end
 * against a real model, without the rest of the runtime's plumbing in the way.
 *
 * What this exercises:
 *  - `runAgent` reads `provider.agentModel` + `provider.agentView` and calls
 *    `aiGenerateText({ tools, stopWhen: stepCountIs(8), output })`.
 *  - The vendor split fires: Anthropic/OpenAI get `Output.object({ schema })`,
 *    DeepSeek/MiniMax get `Output.json()` (text + `parseAnswerAsText`).
 *  - The one `codegenTools` read tool is exposed (`lookup`) and the model may
 *    call it any number of times.
 *  - Lifecycle hooks land: every `tool-call` and `tool-result` is printed in
 *    order, with `name`, `args`, `result`/`error`, and `durationMs`.
 *
 * What this does NOT exercise:
 *  - The runtime's runtime hookup (`generationRun.ts` not yet passing
 *    `onToolEvent` to `generateGoof`). See `docs/The Generation Prompt.md`.
 *  - Triage, scenarios, repair loop, tests call, validation, compile, storage.
 *    All of those are pipeline-level; this is the agent-loop level.
 *
 *   pnpm --filter @goofs/runtime v2-smoke "A randomly chosen viewer gets their name on stream and their messages spoken."
 *   LLM_PROVIDER=minimax pnpm --filter @goofs/runtime v2-smoke --example spotlight -
 *
 * This spends real money. One call, ~$0.05–$0.25 depending on tool-call count
 * and vendor.
 */
import "../src/env";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUNDLE_REASONING,
  buildGenerationPrompt,
  buildSystemPrompt,
  bundleAnswerToFiles,
  bundleSchema,
  codegenTools,
  MAX_BUNDLE_OUTPUT_TOKENS,
  runAgent,
  type WorkedExample,
  type ToolCallRow,
  type ToolResultRow,
} from "@goofs/codegen";
import { formatUsage, resolveLlmProvider, type ReasoningEffort } from "@goofs/llm";
import type { PlatformId } from "@goofs/goof-sdk";
import { env } from "../src/env";
import { loadWorkedExample, NoSuchExampleError } from "../src/goof/example";
import { readStdin, slugify } from "./lib/cli";

interface Args {
  description: string;
  example: string;
  out: string | null;
  reasoning: ReasoningEffort | null;
  platforms: PlatformId[];
}

function usage(message: string): never {
  console.error(`${message}

  pnpm --filter @goofs/runtime v2-smoke "<description>" [options]

  --example <slug>   bundle under goofs/ to show the model as the worked example
                     (default: spotlight)
  --out <dir>        where to write the bundle (default: apps/runtime/generated/v2-smoke/<slug>)
  --reasoning <e>    none | low | high — reasoning effort (default: ${BUNDLE_REASONING})
  --platform <p>     twitch | none — the step-0 platform pick (default: twitch)

  A description of "-" is read from stdin.`);
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    description: "",
    example: "spotlight",
    out: null,
    reasoning: null,
    platforms: ["twitch"],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--example") args.example = argv[++i] ?? usage("--example needs a slug");
    else if (arg === "--out") args.out = argv[++i] ?? usage("--out needs a directory");
    else if (arg === "--reasoning") {
      const effort = argv[++i];
      if (effort !== "none" && effort !== "low" && effort !== "high") {
        usage("--reasoning needs one of: none, low, high");
      }
      args.reasoning = effort;
    }
    else if (arg === "--platform") {
      const p = argv[++i];
      if (p !== "twitch" && p !== "none") usage("--platform needs one of: twitch, none");
      args.platforms = p === "none" ? [] : ["twitch"];
    }
    else if (arg.startsWith("--")) usage(`Unknown option ${arg}`);
    else if (args.description) usage("Only one description, please — quote it.");
    else args.description = arg;
  }
  if (!args.description) usage("Describe the goof you want.");
  return args;
}

const args = parseArgs(process.argv.slice(2));
const description = args.description === "-" ? await readStdin() : args.description;
if (!description) usage("Nothing arrived on stdin.");

const provider = resolveLlmProvider();
console.log(
  `provider=${provider.name} model=${provider.model}` +
    ` real=${provider.real}` +
    ` schemaLeadsTheRequest=${provider.agentView?.schemaLeadsTheRequest ?? "?"}` +
    ` reasoningDefault=${provider.agentView?.reasoningDefault ?? "(none)"}`
);
console.log(`example=${args.example} reasoning=${args.reasoning ?? BUNDLE_REASONING}`);
console.log(`describing: ${description}\n`);

if (!provider.real) {
  console.error(
    "Resolved to the fixture provider, which cannot run the agent loop." +
      " Set a vendor key (LLM_PROVIDER + its key) and check it with `pnpm --filter @goofs/runtime llm-probe`."
  );
  process.exit(1);
}

let example: WorkedExample;
try {
  example = await loadWorkedExample(env.goofsDir, args.example);
} catch (err) {
  if (err instanceof NoSuchExampleError) {
    console.error(err.message);
    process.exit(2);
  }
  throw err;
}

// Build the prompts exactly as a bundle round does. `buildGenerationPrompt` here takes
// empty scenarios and an empty tests string because we are *not* running the full
// pipeline — there are no drafted sentences and no pre-written tests. The system prompt
// still carries the worked example on `bundleFirst`, which is what we want: the model's
// first round in the measurement battery is also a `bundleFirst` round.
//
// Under v2 the `## The platform` section is no longer inlined; the prompt tells the
// model to use `lookup` instead. That is the prompt-size win Phase C was built for —
// without it, the surface is paid on every call and the agent loop has nothing to gain.
const system = buildSystemPrompt(example, args.platforms, "bundleFirst");
const prompt = buildGenerationPrompt(description);

// Lifecycle hook: prints every tool call and result as it happens, in order, with
// enough detail to see what the model asked for and how long the tool took. The
// dashboard's "model activity" timeline is the same shape, written to
// `generation_events`; this is its console-output cousin.
const events: Array<ToolCallRow | ToolResultRow> = [];
const onToolEvent = (row: ToolCallRow | ToolResultRow) => {
  events.push(row);
  if (row.kind === "tool-call") {
    console.log(`  tool-call: ${row.name}(${JSON.stringify(row.args)}) @ ${row.t}ms`);
  } else {
    if (row.ok) {
      const preview = row.result ?? "";
      console.log(`  tool-result: ${row.name} ok (${row.durationMs}ms, ${preview.length} chars)`);
      if (preview.length > 0 && preview.length < 240) {
        console.log(`    → ${preview.replace(/\n/g, " ")}`);
      }
    } else {
      console.log(`  tool-result: ${row.name} FAILED (${row.durationMs}ms): ${row.error}`);
    }
  }
};

const started = Date.now();
const result = await runAgent({
  provider,
  system,
  prompt,
  tools: codegenTools,
  schema: bundleSchema,
  maxOutputTokens: MAX_BUNDLE_OUTPUT_TOKENS,
  reasoning: args.reasoning ?? BUNDLE_REASONING,
  onToolEvent,
});

const wall = ((Date.now() - started) / 1000).toFixed(1);
const toolCallCount = events.filter((e) => e.kind === "tool-call").length;
const toolResultCount = events.filter((e) => e.kind === "tool-result").length;
const toolFailures = events.filter((e) => e.kind === "tool-result" && !e.ok).length;

console.log(`\n${"=".repeat(70)}`);
console.log(`${result.object.name} — ${result.object.summary}`);
console.log(
  `${formatUsage(result.usage)}, billed as ${result.usage.provider}/${result.usage.model},` +
    ` ${wall}s`
);
console.log(
  `agent loop: ${toolCallCount} tool calls / ${toolResultCount} tool results` +
    (toolFailures > 0 ? ` / ${toolFailures} tool failures` : "")
);

if (result.object.caveats.length > 0) {
  console.log(`\ncaveats the model admitted:`);
  for (const c of result.object.caveats) console.log(`  - ${c}`);
}

const files = bundleAnswerToFiles(result.object, "");
const slug = slugify(result.object.name);
const outDir = args.out
  ? resolve(args.out)
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "generated", "v2-smoke", slug);

await mkdir(outDir, { recursive: true });
for (const [path, contents] of Object.entries(files)) {
  await writeFile(join(outDir, path), contents, "utf8");
}

// Also write the tool-call log so a future diff can compare which SDK members the model
// reached for on this case vs. another.
await writeFile(
  join(outDir, "tool-events.json"),
  JSON.stringify(events, null, 2),
  "utf8"
);

console.log(`\nwritten to ${outDir}`);

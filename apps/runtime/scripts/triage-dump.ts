/**
 * One triage call, raw output. The point is to see what the model *thought*,
 * not what the zod parser let through — so we print the raw response alongside
 * the parsed verdict.
 *
 * Why this exists: the v2 battery showed MiniMax-M3 refusing the spotlight
 * description ("A randomly chosen viewer gets their name on stream and their
 * messages spoken.") with "the overlay can't show your streamer's name on stream".
 * v1's battery had the same description pass. The triage prompt is byte-identical
 * between v1 and v2. We don't know whether the refusal is a vendor drift, a model
 * drift, or a prompt-context drift — and we can't answer that without reading the
 * raw response.
 *
 *   pnpm --filter @goofs/runtime triage-dump "<description>"           # one call, parsed + raw
 *   pnpm --filter @goofs/runtime triage-dump --spotlight                # the case the v2 battery refused
 *   pnpm --filter @goofs/runtime triage-dump --spotlight --reasoning high # override TRIAGE_REASONING
 *
 * This spends real money. One call, ~$0.005–$0.02 against MiniMax-M3.
 */
import "../src/env";
import { z } from "zod";
import { generateText } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import {
  formatUsage,
  resolveLlmProvider,
  schemaFooter,
  type ReasoningEffort,
} from "@goofs/llm";
import { buildTriagePrompt } from "@goofs/codegen";
import type { PlatformId } from "@goofs/goof-sdk";

interface Args {
  description: string;
  reasoning: ReasoningEffort | null;
  platforms: PlatformId[];
  out: string | null;
}

function usage(message: string): never {
  console.error(`${message}

  pnpm --filter @goofs/runtime triage-dump "<description>" [options]

  --spotlight                the case the v2 battery refused (default if no description)
  --reasoning <e>            none | low | high — override TRIAGE_REASONING for this call
  --platform <p>             twitch | none — the step-0 platform pick (default: twitch)
  --out <file>               write raw response JSON to this file

  One triage call, parsed verdict + raw model output. Real money.`);
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    description: "",
    reasoning: null,
    platforms: ["twitch"],
    out: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      usage("triage-dump — one triage call with raw response dump.");
    }
    if (arg === "--spotlight") {
      args.description =
        "A randomly chosen viewer gets their name on stream and their messages spoken.";
    } else if (arg === "--reasoning") {
      const effort = argv[++i];
      if (effort !== "none" && effort !== "low" && effort !== "high") {
        usage("--reasoning needs one of: none, low, high");
      }
      args.reasoning = effort;
    } else if (arg === "--platform") {
      const p = argv[++i];
      if (p !== "twitch" && p !== "none") usage("--platform needs one of: twitch, none");
      args.platforms = p === "none" ? [] : ["twitch"];
    } else if (arg === "--out") {
      args.out = argv[++i] ?? usage("--out needs a path");
    } else if (arg.startsWith("--")) usage(`Unknown option ${arg}`);
    else if (args.description) usage("Only one description, please — quote it.");
    else args.description = arg;
  }
  if (!args.description) {
    args.description =
      "A randomly chosen viewer gets their name on stream and their messages spoken.";
  }
  return args;
}

/**
 * The exact zod schema `triage.ts` uses. Duplicated here so we can hand the
 * vendor a schema and parse what comes back — but we also keep the raw text,
 * because the zod parse is the part that hides what the model said.
 */
const triageSchema = z.object({
  verdict: z.enum(["build", "cannot_build", "will_not_build"]),
  reason: z.string(),
  missing: z.string(),
  dropped: z.string(),
  buildable: z.string(),
});

const args = parseArgs(process.argv.slice(2));
const provider = resolveLlmProvider();

if (!provider.real) {
  console.error(
    "Resolved to the fixture provider, which has canned answers. Set a vendor key" +
      " (LLM_PROVIDER + its key) and check it with `pnpm --filter @goofs/runtime llm-probe`."
  );
  process.exit(1);
}

// The vendor's `generateObject` path drops reasoning content — it returns only
// `{ object, usage }`. To see what the model thought we have to call the SDK
// directly, which means we re-resolve the model the way `vendor.ts` does.
const apiKey =
  provider.name === "minimax"
    ? process.env.MINIMAX_API_KEY
    : provider.name === "anthropic"
      ? process.env.ANTHROPIC_API_KEY
      : provider.name === "openai"
        ? process.env.OPENAI_API_KEY
        : provider.name === "deepseek"
          ? process.env.DEEPSEEK_API_KEY
          : undefined;
if (!apiKey) {
  console.error(`No API key in env for vendor '${provider.name}'.`);
  process.exit(1);
}

const model =
  provider.name === "minimax"
    ? createAnthropic({
        apiKey,
        baseURL: "https://api.minimax.io/anthropic/v1",
        name: "minimax.messages",
      })(provider.model)
    : createAnthropic({ apiKey })(provider.model);

console.log(`provider=${provider.name} model=${provider.model}`);
console.log(`schemaLeadsTheRequest=${provider.agentView?.schemaLeadsTheRequest ?? "?"}`);
console.log(`reasoningDefault=${provider.agentView?.reasoningDefault ?? "(none)"}`);
console.log(`override reasoning=${args.reasoning ?? "(use TRIAGE_REASONING)"}`);
console.log(`platforms=${args.platforms.join(",") || "(none)"}`);
console.log(`describing: ${args.description}\n`);

// Build the prompt exactly as triage.ts builds it — same system, same prompt
// body, same schema footer, same reasoning effort. Any difference here would
// invalidate the comparison with what triageDescription sends.
const triageSystem =
  "You are triaging feature requests for a platform that generates interactive stream" +
  " segments. You answer with a verdict and nothing else.";
const triageUserPrompt = buildTriagePrompt(args.description, args.platforms);
const fullPrompt = triageUserPrompt + schemaFooter(triageSchema);

const started = Date.now();
const result = await generateText({
  model,
  system: triageSystem,
  prompt: fullPrompt,
  maxOutputTokens: 8000,
  ...(args.reasoning === null
    ? {}
    : {
        // Mirror what reasoningFor() does — translate the effort into the
        // vendor's `providerOptions` via the agentView's reasoningOptions.
        providerOptions: provider.agentView?.reasoningOptions(args.reasoning),
      }),
});
const wall = Date.now() - started;

// Dump the raw response — text, content blocks (for reasoning), usage.
const dump = {
  description: args.description,
  reasoning: args.reasoning,
  wall_ms: wall,
  text: result.text,
  // `result.content` is the array of content blocks — `text` and `reasoning`
  // kinds. Dump whole so the shape the vendor actually returned is on the record.
  content: result.content,
  reasoning: result.reasoning,
  finishReason: result.finishReason,
  usage: result.usage,
  warnings: result.warnings,
};

console.log("--- RAW RESPONSE ---");
console.log(JSON.stringify(dump, null, 2));
console.log("--- END RAW ---\n");

// What triageDescription would have parsed.
let parsed: unknown = undefined;
let parseError: Error | undefined;
try {
  parsed = JSON.parse(result.text);
} catch (err) {
  parseError = err as Error;
}
if (parseError) {
  console.log(`(could not parse as JSON: ${parseError.message})`);
} else {
  const safe = triageSchema.safeParse(parsed);
  if (!safe.success) {
    console.log("(parsed JSON did not match schema)");
    console.log(JSON.stringify(safe.error.format(), null, 2));
  } else {
    console.log("--- PARSED VERDICT ---");
    console.log(JSON.stringify(safe.data, null, 2));
    console.log("--- END PARSED ---\n");
  }
}

if (args.out) {
  const fs = await import("node:fs/promises");
  await fs.writeFile(args.out, JSON.stringify(dump, null, 2), "utf8");
  console.log(`raw response written to ${args.out}`);
}

void formatUsage;

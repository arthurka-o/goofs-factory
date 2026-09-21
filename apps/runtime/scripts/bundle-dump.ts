/**
 * One bundle-call round, raw output. Same shape as triage-dump but for the
 * bundle generation call — what happens when `runAgent` is handed a wide user
 * turn (drafted scenarios + tests file) and the surface-less system prompt
 * that v2 ships with.
 *
 * The v2-first-shot battery's real failure: `chat-as-single-agent` and
 * `chat-as-individuals` returned 348 / 121 chars of prose, no `submit_answer`.
 * The smoke (empty scenarios, empty tests) converges in 9-18 tool calls.
 * This script reproduces the *wide* user turn so we can see what the model
 * emits when the prompt is the size the full pipeline hands it.
 *
 *   pnpm --filter @goofs/runtime bundle-dump --chat-as-single-agent       # the failing case
 *   pnpm --filter @goofs/runtime bundle-dump --spotlight                  # worked example, empty scenarios
 *
 * Real money. One call, ~$0.05–$0.30 depending on tool-call count.
 */
import "../src/env";
import {
  buildGenerationPrompt,
  buildSystemPrompt,
  bundleAnswerToFiles,
  bundleSchema,
  codegenTools,
  BUNDLE_REASONING,
  MAX_BUNDLE_OUTPUT_TOKENS,
  runAgent,
  type ReasoningEffort,
} from "@goofs/codegen";
import { formatUsage, resolveLlmProvider } from "@goofs/llm";
import type { PlatformId } from "@goofs/goof-sdk";
import { loadWorkedExample, NoSuchExampleError } from "../src/goof/example";
import { env } from "../src/env";

interface Args {
  description: string;
  scenarios: string[];
  tests: string | null;
  reasoning: ReasoningEffort | null;
  platforms: PlatformId[];
  example: string;
  out: string | null;
}

function usage(message: string): never {
  console.error(`${message}

  pnpm --filter @goofs/runtime bundle-dump [options]

  --chat-as-single-agent    the failing v2 case (default)
  --spotlight               the worked example (empty scenarios)
  --scenarios "..."         comma-separated scenarios to feed as drafted sentences
  --tests <file>            path to a logic.test.ts to feed as the test file
  --reasoning <e>           none | low | high (default: BUNDLE_REASONING)
  --example <slug>          which worked example to show (default: spotlight)
  --platform <p>            twitch | none (default: twitch)
  --out <dir>               write the bundle to this directory if it converges

  Real money.`);
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    description: "",
    scenarios: [],
    tests: null,
    reasoning: null,
    platforms: ["twitch"],
    example: "spotlight",
    out: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") usage("bundle-dump — one bundle-call round, raw output.");
    else if (arg === "--spotlight") {
      args.description =
        "A randomly chosen viewer gets their name on stream and their messages spoken.";
    } else if (arg === "--chat-as-single-agent") {
      args.description =
        "Every 10 messages in chat one is picked randomly and played on stream.";
      args.scenarios = [
        "Every 10 chat messages, one is picked at random from that batch and the goof reads it out loud on stream, with the viewer's name and the message itself appearing on the overlay while it's spoken.",
        "A counter on the overlay ticks up live with each new chat message and resets to zero each time a pick happens, so viewers can see the next one coming.",
        "Before chat has produced 10 messages, no one has been picked yet and the overlay just shows the count starting from zero.",
        "If one chatter sends several messages in a row, each one of them is in the running, so the same viewer can be picked more than once in a single batch.",
        "The running count and the history of every pick so far are both still there after a restart.",
        "The goof also posts a line in the streamer's chat naming the viewer and the message that was just played, so anyone catching it on mute or late can still see what got picked.",
      ];
    } else if (arg === "--chat-as-individuals") {
      args.description =
        "Viewers type !fight to join a brawl, I press a button to run a round, and the AI narrates" +
        " who won in the voice of a boxing announcer.";
      args.scenarios = [
        "When the streamer presses the round button, the AI picks one winner from everyone who typed !fight and narrates the result in a boxing announcer voice through the stream audio, with the winner highlighted on the overlay.",
        "Viewers who type !fight in chat appear on the brawl roster shown on the overlay.",
        "If no one has typed !fight yet, pressing the round button does nothing visible.",
        "A viewer who types !fight a second time is not added to the roster again.",
        "Every viewer who typed !fight before a stream restart is still on the roster when the stream comes back.",
      ];
    } else if (arg === "--scenarios") {
      const list = argv[++i];
      if (!list) usage("--scenarios needs a quoted, |-separated list");
      args.scenarios = list.split("|").map((s) => s.trim()).filter(Boolean);
    } else if (arg === "--tests") {
      args.tests = argv[++i] ?? usage("--tests needs a file path");
    } else if (arg === "--reasoning") {
      const effort = argv[++i];
      if (effort !== "none" && effort !== "low" && effort !== "high") {
        usage("--reasoning needs one of: none, low, high");
      }
      args.reasoning = effort;
    } else if (arg === "--example") {
      args.example = argv[++i] ?? usage("--example needs a slug");
    } else if (arg === "--platform") {
      const p = argv[++i];
      if (p !== "twitch" && p !== "none") usage("--platform needs one of: twitch, none");
      args.platforms = p === "none" ? [] : ["twitch"];
    } else if (arg === "--out") {
      args.out = argv[++i] ?? usage("--out needs a directory");
    } else if (arg.startsWith("--")) usage(`Unknown option ${arg}`);
    else if (args.description) usage("Only one description, please — quote it.");
    else args.description = arg;
  }
  if (!args.description) {
    args.description =
      "Every 10 messages in chat one is picked randomly and played on stream.";
    args.scenarios = [
      "Every 10 chat messages, one is picked at random from that batch and the goof reads it out loud on stream, with the viewer's name and the message itself appearing on the overlay while it's spoken.",
    ];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const provider = resolveLlmProvider();

if (!provider.real) {
  console.error(
    "Resolved to the fixture provider. Set a vendor key (LLM_PROVIDER + its key)" +
      " and check it with `pnpm --filter @goofs/runtime llm-probe`."
  );
  process.exit(1);
}

let example;
try {
  example = await loadWorkedExample(env.goofsDir, args.example);
} catch (err) {
  if (err instanceof NoSuchExampleError) {
    console.error(err.message);
    process.exit(2);
  }
  throw err;
}

let tests = "";
if (args.tests) {
  const fs = await import("node:fs/promises");
  tests = await fs.readFile(args.tests, "utf8");
}

const system = buildSystemPrompt(example, args.platforms, "bundleFirst");
const prompt = buildGenerationPrompt(
  args.description,
  args.scenarios.map((text) => ({ text, outward: false })),
  tests
);

console.log(`provider=${provider.name} model=${provider.model}`);
console.log(`scenarios=${args.scenarios.length} tests=${tests.length > 0 ? `${tests.length} chars` : "(none)"}`);
console.log(`reasoning=${args.reasoning ?? BUNDLE_REASONING}`);
console.log(`worked example=${args.example}\n`);

// Run the agent. We use the same `runAgent` the pipeline uses, so what we see
// is what the pipeline sees — including the agent loop, the tool registry,
// and the lifecycle hooks. The tool events are dumped as they fire.
const events: Array<{ kind: string; name: string; [k: string]: unknown }> = [];
const started = Date.now();
let result: Awaited<ReturnType<typeof runAgent<typeof bundleSchema>>>;
try {
  result = await runAgent<typeof bundleSchema>({
    provider,
    system,
    prompt,
    schema: bundleSchema,
    tools: codegenTools,
    maxOutputTokens: MAX_BUNDLE_OUTPUT_TOKENS,
    reasoning: args.reasoning ?? BUNDLE_REASONING,
    onToolEvent: (row) => {
      events.push(row);
      if (row.kind === "tool-call") {
        const argPreview = JSON.stringify(row.args).slice(0, 120);
        console.log(`  tool-call  ${row.name}(${argPreview}) @ ${row.t}ms`);
      } else {
        const summary =
          row.ok ? `${row.durationMs}ms, ${(row.result ?? "").length} chars` :
          `FAILED ${row.durationMs}ms: ${row.error}`;
        console.log(`  tool-result ${row.name} ${summary}`);
        if (row.ok && (row.result ?? "").length > 0 && (row.result ?? "").length < 240) {
          console.log(`    → ${(row.result ?? "").replace(/\n/g, " ")}`);
        }
      }
    },
  });
} catch (err) {
  console.log(`\nrunAgent threw after ${((Date.now() - started) / 1000).toFixed(1)}s:`);
  console.log((err as Error).message);
  if ((err as { text?: string }).text) {
    console.log("\npartial text the model emitted before failing:");
    console.log((err as { text: string }).text);
  }
  process.exit(0);
}
const wall = Date.now() - started;

console.log(`\n--- SUBMIT ANSWER ---`);
console.log(`name: ${result.object.name}`);
console.log(`summary: ${result.object.summary}`);
console.log(`caveats: ${JSON.stringify(result.object.caveats)}`);
console.log(`--- END SUBMIT ANSWER ---\n`);

console.log(`wall: ${(wall / 1000).toFixed(1)}s`);
console.log(`tool calls: ${events.filter((e) => e.kind === "tool-call").length}`);
console.log(`usage: ${formatUsage(result.usage)}`);

if (args.out) {
  const fs = await import("node:fs/promises");
  await fs.mkdir(args.out, { recursive: true });
  const files = bundleAnswerToFiles(result.object, tests);
  for (const [path, contents] of Object.entries(files)) {
    await fs.writeFile(`${args.out}/${path}`, contents, "utf8");
  }
  await fs.writeFile(`${args.out}/tool-events.json`, JSON.stringify(events, null, 2), "utf8");
  console.log(`\nbundle written to ${args.out}`);
}

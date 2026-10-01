/**
 * Describes a goof in plain language and prints what comes back — the **codegen half only**.
 *
 * Describe → generate → validate → repair → compile. No screens, no triage, no scenarios, and
 * **no database**: it calls `generateGoof` directly rather than through `GenerationJobs`, so
 * this is the pipeline on its own, pointed at a description and watched — what the creation
 * flow's later steps needed working before they were worth building around
 * ([the creation flow](../../../docs/Goof%20Creation%20Flow.md)).
 *
 * It compiles the result through the runtime's own `compileBundle` rather than stopping at
 * validation, because "compilation is a precondition of storage" is the property that moves
 * "it didn't build" off the stream — and a pipeline that has never once handed its output to
 * the real loader has not demonstrated it.
 *
 * **What it does NOT do, and Arthur's standing gripe:** the bundle is written to
 * `apps/runtime/generated/<slug>` and nowhere else. No definition, no version, no instance —
 * so after a run that spent real tokens there is nothing to open on the platform and poke at.
 * `generate-web` is the end-to-end path that stores; use it when the goal is a working goof
 * rather than a measurement of the rounds. (`docs/STATUS.md`.)
 *
 *   pnpm --filter @goofs/runtime generate-goof "a bingo board the streamer writes themselves"
 *   pnpm --filter @goofs/runtime generate-goof --attempts 6 --out /tmp/goof -
 */
// Imported for its side effect: it is what anchors `.env` to the repo root.
import "../src/env";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildGenerationPrompt,
  buildSystemPrompt,
  buildTestsPrompt,
  BUNDLE_REASONING,
  DEFAULT_MAX_ATTEMPTS,
  formatValidationProblems,
  generateGoof,
  type CallShape,
  type WorkedExample,
} from "@goofs/codegen";
import { formatUsage, resolveLlmProvider, type ReasoningEffort } from "@goofs/llm";
import type { PlatformId } from "@goofs/goof-sdk";
import { env } from "../src/env";
import { loadWorkedExample, NoSuchExampleError } from "../src/goof/example";
import { compileBundle, BundleCompileError } from "../src/goof/loader";
import { runBundleTests } from "../src/goof/testRunner";
import { readStdin, slugify } from "./lib/cli";

interface Args {
  description: string;
  example: string;
  attempts: number;
  out: string | null;
  printPrompt: boolean;
  /** Which call's system prompt `--print-prompt` shows. A generation's round 0 is `bundleFirst`. */
  callShape: CallShape;
  reasoning: ReasoningEffort | null;
  testsReasoning: ReasoningEffort | null;
  platforms: PlatformId[];
}

function usage(message: string): never {
  console.error(`${message}

  pnpm --filter @goofs/runtime generate-goof "<description>" [options]

  --example <slug>   bundle under goofs/ to show the model as the worked example
                     (default: spotlight — bingo is deliberately not an example, so
                     regenerating it proves something)
  --attempts <n>     total model calls: one generation plus repair rounds
                     (default: ${DEFAULT_MAX_ATTEMPTS})
  --out <dir>        where to write the bundle (default: apps/runtime/generated/<slug>)
  --reasoning <e>    none | low | high — how hard each round thinks, overriding
                     BUNDLE_REASONING. Thinking bills as output, which is most of what
                     a round costs, so this is the dial worth measuring against.
  --tests-reasoning <e>
                     the same dial for the call that writes the acceptance tests,
                     overriding TESTS_REASONING. Held separate because measuring one
                     means holding the other still.
  --platform <p>     twitch | none — the step-0 platform pick (default: twitch).
                     "none" is the neutral core only, no goof.twitch
  --print-prompt     print exactly what the model would be sent and exit, contacting
                     nothing and spending nothing
  --call-shape <s>   which call's system prompt --print-prompt shows:
                     bundleFirst | bundle | tests | reviseTests
                     (default: bundleFirst — a generation's round 0. "bundle" is a
                     *repair* round, which drops the worked example and is much smaller;
                     printing that one is how a prompt-size claim ends up describing a
                     call no generation makes on its first pass)

  A description of "-" is read from stdin.`);
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    description: "",
    example: "spotlight",
    attempts: DEFAULT_MAX_ATTEMPTS,
    out: null,
    printPrompt: false,
    callShape: "bundleFirst",
    reasoning: null,
    testsReasoning: null,
    platforms: ["twitch"],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--print-prompt") args.printPrompt = true;
    else if (arg === "--call-shape") {
      const s = argv[++i];
      if (s !== "bundleFirst" && s !== "bundle" && s !== "tests" && s !== "reviseTests") {
        usage("--call-shape needs one of: bundleFirst, bundle, tests, reviseTests");
      }
      args.callShape = s;
    }
    else if (arg === "--platform") {
      const p = argv[++i];
      if (p !== "twitch" && p !== "none") usage("--platform needs one of: twitch, none");
      args.platforms = p === "none" ? [] : ["twitch"];
    }
    else if (arg === "--example") args.example = argv[++i] ?? usage("--example needs a slug");
    else if (arg === "--out") args.out = argv[++i] ?? usage("--out needs a directory");
    else if (arg === "--reasoning" || arg === "--tests-reasoning") {
      const effort = argv[++i];
      if (effort !== "none" && effort !== "low" && effort !== "high") {
        usage(`${arg} needs one of: none, low, high`);
      }
      if (arg === "--reasoning") args.reasoning = effort;
      else args.testsReasoning = effort;
    }
    else if (arg === "--attempts") {
      args.attempts = Number(argv[++i]);
      if (!Number.isInteger(args.attempts) || args.attempts < 1) {
        usage("--attempts needs a whole number of 1 or more");
      }
    } else if (arg.startsWith("--")) usage(`Unknown option ${arg}`);
    else if (args.description) usage("Only one description, please — quote it.");
    else args.description = arg;
  }

  if (!args.description) usage("Describe the goof you want.");
  return args;
}

async function loadExample(slug: string): Promise<WorkedExample> {
  try {
    return await loadWorkedExample(env.goofsDir, slug);
  } catch (err) {
    if (err instanceof NoSuchExampleError) usage(err.message);
    throw err;
  }
}

const args = parseArgs(process.argv.slice(2));
const description = args.description === "-" ? await readStdin() : args.description;
if (!description) usage("Nothing arrived on stdin.");

/**
 * Printed rather than transcribed into a document, and printed *before* a provider is
 * resolved so it costs nothing and works on a checkout with no keys. A prompt is the one
 * artifact here that must never be described second-hand — two thirds of it is generated from
 * the packages and the example bundle, so a copy in a doc is stale the moment either moves.
 */
if (args.printPrompt) {
  const example = await loadExample(args.example);
  // `bundleFirst`, not the `bundle` default. A generation's round 0 writes the bundle from
  // the worked example and the tests, and that is the call a reader asking "what does the
  // model get sent?" means; the default `bundle` shape is a *repair* round, which omits the
  // example and reads about a third smaller. Printing the repair shape under a command whose
  // whole job is to describe the real one is how the prompt-size table in
  // `docs/The Generation Prompt.md` came to claim a 78% saving that the prompt does not have.
  console.log(buildSystemPrompt(example, args.platforms, args.callShape));
  // Two user turns now, on one shared system prompt: the tests are written first and by their
  // own call, and the round that writes the code is shown them as input it may not change.
  console.log(`\n${"=".repeat(78)}\n=== user turn 1: the tests ===\n`);
  console.log(buildTestsPrompt(description, [], args.platforms));
  console.log(`\n${"=".repeat(78)}\n=== user turn 2: the bundle ===\n`);
  console.log(buildGenerationPrompt(description, [], "// logic.test.ts, as written by the call above"));
  process.exit(0);
}

const provider = resolveLlmProvider();
console.log(`provider=${provider.name} model=${provider.model} real=${provider.real}`);

/**
 * The fixture answers every prompt with canned text from a fixed bank, so it will produce
 * four rounds of nonsense and a bill of zero. That is the right stand-in for rehearsal and
 * for the tests — it is what lets the repair loop be exercised on a fresh checkout — but
 * pointing this command at it would only look like a failed generation.
 */
if (!provider.real) {
  console.error(
    "Resolved to the fixture provider, which cannot write code. Set a vendor key" +
      " (LLM_PROVIDER + its key) and check it with `pnpm --filter @goofs/runtime llm-probe`."
  );
  process.exit(1);
}

const example = await loadExample(args.example);
console.log(
  `example=${args.example} attempts=${args.attempts}` +
    ` reasoning=${args.reasoning ?? `${BUNDLE_REASONING} (default)`}`
);
console.log(`describing: ${description}\n`);

const started = Date.now();
const result = await generateGoof({
  provider,
  example,
  description,
  platforms: args.platforms,
  maxAttempts: args.attempts,
  ...(args.reasoning === null ? {} : { reasoning: args.reasoning }),
  ...(args.testsReasoning === null ? {} : { testsReasoning: args.testsReasoning }),
  runTests: runBundleTests,
  onRetry: (err) => {
    console.log(`  ! ${err.message} — asking once more (that answer is still billed)`);
  },
  onTests: (written) => {
    console.log(
      `tests: ${written.tests.split("\n").length} lines (${formatUsage(written.usage)})`
    );
    for (const scenario of written.missing) {
      console.log(`    ! no case is named "${scenario.text}"`);
    }
    for (const problem of written.typeProblems) {
      console.log(`    ! ${problem.file}:${problem.line}: ${problem.message}`);
    }
  },
  onAttempt: (attempt) => {
    const what = attempt.round === 1 ? "generated" : "repaired";
    const verdict =
      attempt.problems.length === 0 ? "valid" : `${attempt.problems.length} problems`;
    console.log(
      `round ${attempt.round}: ${what}, ${verdict} (${formatUsage(attempt.usage)})`
    );
    for (const line of formatValidationProblems(attempt.problems, 8)) {
      console.log(`    ${line}`);
    }
  },
});

const slug = slugify(result.name);
const outDir = args.out
  ? resolve(args.out)
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "generated", slug);

// Written even on failure: a bundle that missed by one type error is the most useful thing
// this command produces, and reading it is how the prompt gets better.
await mkdir(outDir, { recursive: true });
for (const [path, contents] of Object.entries(result.files)) {
  await writeFile(join(outDir, path), contents, "utf8");
}

console.log(
  `\n${result.name} — ${result.summary}` +
    `\n${result.usage.calls} calls, ${formatUsage(result.usage)},` +
    ` billed as ${result.usage.provider}/${result.usage.model}` +
    `, ${((Date.now() - started) / 1000).toFixed(1)}s` +
    `\nwritten to ${outDir}`
);

if (!result.ok) {
  console.error(`\nFAILED after ${result.attempts.length} rounds:`);
  for (const line of formatValidationProblems(result.problems)) console.error(`  ${line}`);
  process.exit(1);
}

/**
 * Validation says the files are right; this says the platform can actually load them. It is
 * a weaker claim than it sounds — the goof has not run, nothing has been rehearsed, and no
 * generated test exists to say it does what was asked. What it does rule out is the class of
 * failure that would otherwise surface at seed time.
 */
try {
  const compiled = await compileBundle(result.files, { cacheRoot: env.goofCacheDir });
  console.log(
    `compiled: ${compiled.bundleHash.slice(0, 12)}` +
      `, capabilities [${compiled.capabilities.join(", ") || "none"}]` +
      `, ${compiled.controlsManifest.length} controls` +
      `, ${compiled.viewChunkPath ? "with an overlay" : "no overlay"}`
  );
} catch (err) {
  console.error("\nFAILED to compile, after passing validation:");
  const problems = err instanceof BundleCompileError ? err.problems : [String(err)];
  for (const problem of problems) console.error(`  ${problem}`);
  // Worth knowing loudly rather than quietly: validation exists precisely so this cannot
  // happen, so every occurrence is a hole in it and belongs in the notes.
  process.exit(1);
}

/**
 * Describes a goof in plain language and prints what comes back.
 *
 * The headless half of [the creation flow](../../../docs/Goof%20Creation%20Flow.md): describe,
 * generate, validate, repair, compile. No screens, no triage, no storage — the pipeline on its
 * own, where it can be pointed at a description and watched, which is what the flow's later
 * steps need to already work before they are worth building around.
 *
 * It compiles the result through the runtime's own `compileBundle` rather than stopping at
 * validation, because "compilation is a precondition of storage" is the property that moves
 * "it didn't build" off the stream — and a pipeline that has never once handed its output to
 * the real loader has not demonstrated it.
 *
 *   pnpm --filter @goofs/runtime generate-goof "a bingo board the streamer writes themselves"
 *   pnpm --filter @goofs/runtime generate-goof --attempts 6 --out /tmp/goof -
 */
// Imported for its side effect: it is what anchors `.env` to the repo root.
import "../src/env";
import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildGenerationPrompt,
  buildSystemPrompt,
  formatValidationProblems,
  generateGoof,
  type WorkedExample,
} from "@goofs/codegen";
import { resolveLlmProvider } from "@goofs/llm";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { env } from "../src/env";
import { compileBundle, BundleCompileError } from "../src/goof/loader";
import { runBundleTests } from "../src/goof/testRunner";
import { CONTRACT_GOOFS } from "../src/goof/seed";

interface Args {
  description: string;
  example: string;
  attempts: number;
  out: string | null;
  printPrompt: boolean;
}

function usage(message: string): never {
  console.error(`${message}

  pnpm --filter @goofs/runtime generate-goof "<description>" [options]

  --example <slug>   bundle under goofs/ to show the model as the worked example
                     (default: spotlight — bingo is deliberately not an example, so
                     regenerating it proves something)
  --attempts <n>     total model calls: one generation plus repair rounds (default: 4)
  --out <dir>        where to write the bundle (default: apps/runtime/generated/<slug>)
  --print-prompt     print exactly what the model would be sent and exit, contacting
                     nothing and spending nothing

  A description of "-" is read from stdin.`);
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    description: "",
    example: "spotlight",
    attempts: 4,
    out: null,
    printPrompt: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--print-prompt") args.printPrompt = true;
    else if (arg === "--example") args.example = argv[++i] ?? usage("--example needs a slug");
    else if (arg === "--out") args.out = argv[++i] ?? usage("--out needs a directory");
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

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

/** Reads a bundle directory the way the seeder does — every `.ts`/`.tsx` file, as one unit. */
async function readBundle(dir: string): Promise<GoofBundleFiles> {
  const files: GoofBundleFiles = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files[entry.name] = await readFile(join(dir, entry.name), "utf8");
    }
  }
  return files;
}

async function loadExample(slug: string): Promise<WorkedExample> {
  const dir = join(env.goofsDir, slug);
  const files = await readBundle(dir).catch(() => {
    usage(`No bundle at ${dir}`);
  });
  if (Object.keys(files).length === 0) usage(`No bundle files in ${dir}`);

  // The description a streamer would have typed to get this bundle, taken from where the
  // seeder already keeps it. Inventing a second one here would mean the example teaches the
  // model a mapping from description to code that nothing else in the system agrees with.
  const seeded = CONTRACT_GOOFS.find((goof) => goof.slug === slug);
  if (!seeded) {
    usage(`No description on record for ${slug} — add it to CONTRACT_GOOFS or pick another.`);
  }
  return { description: seeded.description, files };
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "goof"
  );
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
  console.log(buildSystemPrompt(example));
  console.log(`\n${"=".repeat(78)}\n=== user turn ===\n`);
  console.log(buildGenerationPrompt(description));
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
console.log(`example=${args.example} attempts=${args.attempts}`);
console.log(`describing: ${description}\n`);

const started = Date.now();
const result = await generateGoof({
  provider,
  example,
  description,
  maxAttempts: args.attempts,
  runTests: runBundleTests,
  onAttempt: (attempt) => {
    const what = attempt.round === 1 ? "generated" : "repaired";
    const verdict =
      attempt.problems.length === 0 ? "valid" : `${attempt.problems.length} problems`;
    console.log(
      `round ${attempt.round}: ${what}, ${verdict} ` +
        `(${attempt.usage.inputTokens} in / ${attempt.usage.outputTokens} out)`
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
    `\n${result.usage.calls} calls, ${result.usage.inputTokens} in / ` +
    `${result.usage.outputTokens} out, billed as ${result.usage.provider}/${result.usage.model}` +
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

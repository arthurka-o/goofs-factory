/**
 * One CLI for the generation path: a subcommand per stage, the two whole flows, the prompt dump
 * and the three connectivity probes. A stage subcommand given no description runs its battery
 * from `scripts/batteries/*.json`.
 *
 *   pnpm --filter @goofs/runtime harness triage
 *   pnpm --filter @goofs/runtime harness build "a bingo board chat can fill in" --out /tmp/goof
 *   pnpm --filter @goofs/runtime harness chat <instanceId> "make the squares pink"
 *   pnpm --filter @goofs/runtime harness prompts
 *   pnpm --filter @goofs/runtime harness llm | twitch | tts
 *
 * Real money on everything but `prompts`, `twitch` and `tts`.
 */
import "../src/env";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { goofDefinitions, goofDefinitionVersions, goofInstances } from "@goofs/db";
import type { PlatformId } from "@goofs/goof-sdk";
import {
  bundleSchema, CAPS, createHarness, createModel, deriveSurface, renderPrompt, runStage,
  scenariosSchema, testsSchema, triageSchema,
  type BundleFiles, type Harness, type Model, type PromptName, type RunTests, type WorkedExample,
} from "@goofs/harness";
// The prompt formatters exist but `index.ts` does not re-export them yet; that wiring is
// integration's. Until it does, the slots have to be filled through the module they live in.
import { formatExample, formatScenarios } from "@goofs/harness/src/prompts";
import { resolveLlmVendor } from "@goofs/llm";
import { extensionForContentType, resolveTtsProvider } from "@goofs/tts";
import type { Problem, RunEvent, Scenario, Usage } from "@goofs/types";
import { env } from "../src/env";
import { loadWorkedExample } from "../src/goof/example";
import { definitionScenarios } from "../src/goof/library";
import { runBundleTests } from "../src/goof/testRunner";

const USAGE = `harness <command> [args] [--out dir] [--tests file]

  triage | scenarios | tests | bundle   one stage, over its battery or your description
  build "<description>"                  draft the sentences, approve them, build
  chat <instanceId> "<text>"              one message against a stored goof
  prompts                                every prompt, rendered
  llm | twitch | tts                     connectivity probes`;

const PROMPTS: PromptName[] = ["system-code", "system-gate", "triage", "scenarios", "triage-scenarios", "tests", "bundle", "patch", "repair", "changelog", "retry"];

/** One stage and what it needs to run alone. `tests` and `bundle` share a battery: both need sentences. */
const STAGES = {
  triage: { battery: "triage", system: "system-gate", prompt: "triage", schema: triageSchema, caps: CAPS.triage },
  scenarios: { battery: "scenarios", system: "system-gate", prompt: "scenarios", schema: scenariosSchema, caps: CAPS.scenarios },
  tests: { battery: "code", system: "system-code", prompt: "tests", schema: testsSchema, caps: CAPS.tests },
  bundle: { battery: "code", system: "system-code", prompt: "bundle", schema: bundleSchema, caps: CAPS.bundle },
} as const;

interface Case {
  name?: string;
  description: string;
  scenarios?: Scenario[];
  /** Triage only: what a correct gate says, and what the case probes. */
  expect?: string;
  why?: string;
}

export interface Cli {
  model: Model;
  harness: Harness;
  example: WorkedExample;
  runTests: RunTests;
  platforms: PlatformId[];
  say(line: string): void;
}

type Emit = (event: RunEvent) => void;
type Flags = Record<string, string>;
type Args = string[];

/** Returns the process exit code. */
export async function runCli(argv: string[], cli: Cli): Promise<number> {
  const { args, flags } = parse(argv);
  const command = args[0] ?? "";
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  const signal = controller.signal;
  const emit: Emit = (event) => cli.say(`  ${JSON.stringify(event)}`);

  if (command in STAGES) return stages(command as keyof typeof STAGES, args.slice(1), flags, cli, signal, emit);
  if (command === "build") return build(args.slice(1), flags, cli, signal, emit);
  if (command === "chat") return chat(args.slice(1), flags, cli, signal, emit);
  if (command === "twitch") return twitch(Number(args[1]) || 30, cli);
  if (command === "prompts") {
    const slots = slotsFor(cli, battery("code")[0], "");
    for (const name of PROMPTS) cli.say(`\n===== ${name} =====\n${renderPrompt(name, slots)}`);
    return 0;
  }
  if (command === "llm") {
    // Built as a variable, not a literal: this branch's `CompleteRequest` still requires the
    // `tools` / `emit` / `turn` fields that the contracts have since dropped.
    const request = {
      system: "You invent small Twitch stream games.",
      prompt: "Invent one, in the given shape.",
      schema: z.object({ name: z.string(), players: z.number().int().min(2).max(8), rules: z.array(z.string()).min(2) }),
      caps: CAPS.triage,
      signal,
      emit,
      tools: [],
      turn: 0,
    };
    const { object, usage } = await cli.model.complete(request);
    cli.say(`${cli.model.name}/${cli.model.model}: ${JSON.stringify(object)} — ${spent(usage)}`);
    return 0;
  }
  if (command === "tts") {
    const provider = resolveTtsProvider();
    if (!provider.audible) {
      cli.say("TTS resolved to silence — check the provider's credentials");
      return 1;
    }
    const audio = await provider.synthesize({ text: "Testing, one two three." });
    const path = join(flags.out ?? ".", `${provider.name}-probe${extensionForContentType(audio.contentType)}`);
    writeFileSync(path, audio.audio);
    cli.say(`${audio.audio.byteLength} bytes -> ${path}`);
    return 0;
  }
  cli.say(USAGE);
  return 2;
}

async function stages(name: keyof typeof STAGES, args: Args, flags: Flags, cli: Cli, signal: AbortSignal, emit: Emit): Promise<number> {
  const stage = STAGES[name];
  const cases: Case[] = args.length > 0 ? [{ description: args.join(" ") }] : battery(stage.battery);
  const tests = flags.tests ? readFileSync(flags.tests, "utf8") : "";
  let misses = 0;

  for (const item of cases) {
    const slots = slotsFor(cli, item, tests);
    const started = Date.now();
    const { object, usage } = await runStage(
      { model: cli.model, emit, signal },
      {
        name,
        system: renderPrompt(stage.system, slots),
        prompt: renderPrompt(stage.prompt, slots),
        schema: stage.schema as z.ZodTypeAny,
        caps: stage.caps,
      }
    );
    // Only the triage battery is scored; a description of your own is read, not graded.
    const scored = item.expect === undefined || (object as { verdict?: string }).verdict === item.expect;
    if (!scored) misses += 1;
    const label = item.name ?? JSON.stringify(item.description.slice(0, 72));
    cli.say(`${scored ? "  ok" : "MISS"}  ${label} — ${Date.now() - started}ms, ${spent(usage)}`);
    cli.say(JSON.stringify(object, null, 2));
    if (!scored) cli.say(`  expected ${item.expect} — this case probes: ${item.why}`);
  }

  cli.say(`${cases.length} case(s), ${misses} mismatch(es)`);
  return misses > 0 ? 1 : 0;
}

async function build(args: Args, flags: Flags, cli: Cli, signal: AbortSignal, emit: Emit): Promise<number> {
  const input = {
    description: args.join(" ") || battery("scenarios")[0].description,
    platforms: cli.platforms,
    signal,
    emit,
  };

  // The two calls a streamer makes: draft the sentences, then build what was drafted.
  let result = await cli.harness.build(input);
  if (result.outcome === "scenarios") {
    const approved = result.scenarios.map((scenario) => ({ ...scenario, edited: false }));
    result = await cli.harness.build({ ...input, scenarios: approved });
  }

  cli.say(result.outcome);
  if (result.outcome === "built") {
    cli.say(`${result.name}: ${result.summary}`);
    for (const caveat of result.caveats) cli.say(`  caveat: ${caveat}`);
    if (flags.out) writeFiles(flags.out, result.files);
    return 0;
  }
  if (result.outcome === "blocked") {
    cli.say(`${result.report.outcome}: ${result.report.reason}`);
    return 1;
  }
  if (result.outcome === "failed") {
    cli.say(result.stuck ? "stuck — two rounds with the identical problems" : "failed");
    problems(cli, result.problems);
    return 1;
  }
  for (const scenario of result.scenarios) cli.say(`  - ${scenario.text}`);
  return 0;
}

async function chat(args: Args, flags: Flags, cli: Cli, signal: AbortSignal, emit: Emit): Promise<number> {
  // Imported here so the subcommands that touch neither the database nor Twitch stay free of both.
  const { db } = await import("../src/db");
  const [instanceId, ...words] = args;
  const [goof] = db
    .select({
      definitionId: goofDefinitions.id,
      description: goofDefinitions.description,
      platforms: goofDefinitions.platforms,
      files: goofDefinitionVersions.files,
    })
    .from(goofInstances)
    .innerJoin(goofDefinitions, eq(goofDefinitions.id, goofInstances.goofDefinitionId))
    .innerJoin(
      goofDefinitionVersions,
      and(
        eq(goofDefinitionVersions.definitionId, goofInstances.goofDefinitionId),
        eq(goofDefinitionVersions.version, goofInstances.pinnedVersion)
      )
    )
    .where(eq(goofInstances.id, instanceId ?? ""))
    .limit(1)
    .all();
  if (!goof) {
    cli.say(`no instance ${instanceId ?? ""}`);
    return 2;
  }

  const session = cli.harness.open({
    files: goof.files,
    description: goof.description,
    platforms: goof.platforms,
    scenarios: definitionScenarios(db, goof.definitionId),
    testsEditable: true,
    signal,
    emit,
  });
  const turn = await session.say(words.join(" "));

  cli.say(turn.outcome);
  if (turn.outcome === "refused") {
    cli.say(turn.reason);
    return 1;
  }
  if (turn.outcome === "failed") {
    problems(cli, turn.problems);
    return 1;
  }
  cli.say(turn.reply);
  if (turn.changed && flags.out) writeFiles(flags.out, turn.files);
  return 0;
}

async function twitch(seconds: number, cli: Cli): Promise<number> {
  const { TwitchAuthSession } = await import("@goofs/twitch/real");
  const { TwitchChatSource } = await import("../src/chatSource/twitch");
  const { db } = await import("../src/db");
  const source = new TwitchChatSource(
    new TwitchAuthSession({
      db,
      streamerId: env.streamerId,
      clientId: env.twitchClientId,
      clientSecret: env.twitchClientSecret,
    })
  );
  await source.connect();
  cli.say(`Twitch accepted the subscription — listening ${seconds}s`);
  let received = 0;
  source.onMessage((message) => {
    received += 1;
    cli.say(`  ${message.displayName}: ${message.text}`);
  });
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  source.disconnect();
  // Zero messages is not a failure: it is an unproven read path, and saying so is the point.
  cli.say(received > 0 ? `ok: ${received} message(s)` : "INCONCLUSIVE: live, and nobody talked");
  return 0;
}

/** Every slot a prompt may reference. Unannotated: the slot set moves with the prompt files. */
function slotsFor(cli: Cli, item: Case, tests: string) {
  return {
    ...deriveSurface(cli.platforms),
    example: formatExample(cli.example),
    description: item.description,
    scenarios: formatScenarios(item.scenarios ?? []),
    tests,
    files: "",
    problems: "",
    missing: "",
    feedback: "",
    reply: "",
  };
}

function problems(cli: Cli, list: Problem[]): void {
  for (const problem of list) cli.say(`  ${problem.file}:${problem.line}: ${problem.message}`);
}

function parse(argv: string[]): { args: Args; flags: Flags } {
  const args: Args = [];
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg.startsWith("--")) flags[arg.slice(2)] = argv[++i] ?? "";
    else args.push(arg);
  }
  return { args, flags };
}

function battery(name: string): Case[] {
  return JSON.parse(readFileSync(new URL(`./batteries/${name}.json`, import.meta.url), "utf8")) as Case[];
}

function spent(usage: Usage): string {
  return `in=${usage.inputTokens} out=${usage.outputTokens} cached=${usage.cachedInputTokens ?? "?"}`;
}

function writeFiles(dir: string, files: BundleFiles): void {
  mkdirSync(dir, { recursive: true });
  for (const [path, contents] of Object.entries(files)) writeFileSync(join(dir, path), contents, "utf8");
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? "";
  const vendor = resolveLlmVendor();
  // Measuring against the credential-free fixture proves nothing, so only the free subcommands
  // are allowed to run without a vendor.
  if (!vendor.real && !["prompts", "twitch", "tts"].includes(command)) {
    console.error("No LLM vendor is configured — set LLM_PROVIDER and its key, then run `harness llm`.");
    process.exit(1);
  }
  const model = createModel(vendor);
  const example = await loadWorkedExample(env.goofsDir);
  const runTests: RunTests = (files) => runBundleTests(files);
  process.exit(
    await runCli(process.argv.slice(2), {
      model,
      harness: createHarness({ model, runTests, example }),
      example,
      runTests,
      platforms: ["twitch"],
      say: (line) => console.log(line),
    })
  );
}

// Run only as a script: the tests import `runCli` from here.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

/**
 * Drives the **web** generation path headless: triage → draft scenarios → approve → build.
 *
 * `generate-goof` is the pipeline on its own — no triage, no scenarios, tests written from the
 * bare description. This runs the thing a browser runs: `GenerationJobs.start` twice, with the
 * drafted sentences approved in between, so the tests call is asked for a case per approved
 * sentence *verbatim* and a failing round reports as one of those sentences.
 *
 * No screen, so approval is automatic: every drafted sentence is accepted untouched
 * (`edited: false`), which is the common real case and keeps the second triage pass free. Pass
 * `--edit-all` to mark them all edited and force that pass to run.
 *
 *   pnpm --filter @goofs/runtime generate-web "<description>"
 *   pnpm --filter @goofs/runtime generate-web --out /tmp/run -   # description on stdin
 *   pnpm --filter @goofs/runtime generate-web --attempts 1 "<description>"   # one round, then stop
 *
 * Writes every round's files (with the acceptance tests alongside them, so a round dir is a
 * complete bundle) and errors under --out (default: apps/runtime/generated/web/<slug>), the
 * same reviewability the web path's `generation_events` rows give and the CLI's on-disk bundle
 * gives.
 *
 * `--attempts 1` is the "stop and look" lever: it caps the repair loop at the first round, so
 * a run that does not converge costs one round instead of three. Point `validate-bundle` at
 * the written `round-1/` dir to see whether the failure is the contract's or the model's
 * before spending more.
 */
import "../src/env";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, inArray } from "drizzle-orm";
import { generationEvents, goofUsageEvents } from "@goofs/db";
import type { ReasoningEffort } from "@goofs/llm";
import type { GenerationJob, RoundEventPayload, SubmittedScenario } from "@goofs/types";
import { env } from "../src/env";
import { db } from "../src/db";
import { GenerationJobs } from "../src/goof/generation";

interface Args {
  description: string;
  out: string | null;
  editAll: boolean;
  attempts: number | null;
  model: string | null;
  reasoning: ReasoningEffort | null;
  testsReasoning: ReasoningEffort | null;
}

function usage(message: string): never {
  console.error(`${message}

  pnpm --filter @goofs/runtime generate-web "<description>" [options]

  --out <dir>            where to write the round artifacts
  --edit-all             mark every scenario edited, forcing the second triage pass
  --attempts <n>         cap the repair loop at n model calls (generation + rounds).
                         --attempts 1 stops after the first round so a failure can be
                         inspected before paying for more. Default: the pipeline's own.
  --model <id>           model id for the generation-side calls (triage, tests, rounds),
                         via LLM_MODEL — a measurement lever, mirrors generate-goof.
                         Drafting keeps its own LLM_MODEL_DRAFT.
  --reasoning <e>        none | low | high — effort for the repair rounds
  --tests-reasoning <e>  the same for the acceptance-tests call

  A description of "-" is read from stdin.`);
  process.exit(2);
}

function effort(arg: string, raw: string | undefined): ReasoningEffort {
  if (raw !== "none" && raw !== "low" && raw !== "high") {
    usage(`${arg} needs one of: none, low, high`);
  }
  return raw;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    description: "",
    out: null,
    editAll: false,
    attempts: null,
    model: null,
    reasoning: null,
    testsReasoning: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--edit-all") args.editAll = true;
    else if (arg === "--out") args.out = argv[++i] ?? usage("--out needs a directory");
    else if (arg === "--attempts") {
      const raw = argv[++i] ?? usage("--attempts needs a number");
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) usage("--attempts needs a positive integer");
      args.attempts = n;
    } else if (arg === "--model") args.model = argv[++i] ?? usage("--model needs an id");
    else if (arg === "--reasoning") args.reasoning = effort(arg, argv[++i]);
    else if (arg === "--tests-reasoning") args.testsReasoning = effort(arg, argv[++i]);
    else if (arg.startsWith("--")) usage(`Unknown option ${arg}`);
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

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "goof"
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const args = parseArgs(process.argv.slice(2));
const description = args.description === "-" ? await readStdin() : args.description;
if (!description) usage("Nothing arrived on stdin.");

// Vendor-blind: a model id passed straight to LLM_MODEL, read at resolve time inside `start`.
if (args.model) process.env.LLM_MODEL = args.model;

const jobs = new GenerationJobs({
  db,
  goofsDir: env.goofsDir,
  cacheRoot: env.goofCacheDir,
  streamerId: env.streamerId,
  ...(args.reasoning ? { bundleReasoning: args.reasoning } : {}),
  ...(args.testsReasoning ? { testsReasoning: args.testsReasoning } : {}),
  ...(args.attempts ? { maxAttempts: args.attempts } : {}),
});

/** Poll one job to a terminal-for-this-phase state. */
async function settle(id: string): Promise<GenerationJob> {
  let last = "";
  for (;;) {
    const job = jobs.get(id);
    if (!job) throw new Error(`job ${id} vanished`);
    const where = job.phase ? `${job.status}/${job.phase} (round ${job.round})` : job.status;
    if (where !== last) {
      console.log(`  · ${where}`);
      last = where;
    }
    if (job.status !== "running") return { ...job } as GenerationJob;
    await sleep(500);
  }
}

const started = Date.now();
console.log(
  `model=${process.env.LLM_MODEL ?? "(vendor default)"}` +
    ` reasoning=${args.reasoning ?? "default"} tests-reasoning=${args.testsReasoning ?? "default"}` +
    ` attempts=${args.attempts ?? "default"}`
);
console.log(`describing: ${description}\n`);

// ---- phase 1: triage + draft ------------------------------------------------
console.log("phase 1 — triage and draft");
const draftJob = await settle(jobs.start(description).id);

if (draftJob.status === "blocked") {
  console.log(`\nBLOCKED by triage (${draftJob.triage?.outcome}):`);
  console.log(`  ${draftJob.triage?.reason}`);
  if (draftJob.triage?.missing) console.log(`  missing: ${draftJob.triage.missing}`);
  process.exit(1);
}
if (draftJob.status === "failed" || draftJob.status !== "scenarios") {
  console.log(`\nphase 1 ended ${draftJob.status}: ${draftJob.error ?? "(no message)"}`);
  process.exit(1);
}

const drafted = draftJob.scenarios ?? [];
console.log(`\ndrafted ${drafted.length} scenarios:`);
drafted.forEach((s, i) =>
  console.log(`  ${i + 1}. ${s.text}${s.outward ? "  [outward]" : ""}`)
);

// ---- phase 2: approve + build ---------------------------------------------
const approved: SubmittedScenario[] = drafted.map((s) => ({ ...s, edited: args.editAll }));
console.log(`\nphase 2 — approving all ${approved.length} untouched, building`);
const buildJob = await settle(jobs.start(description, { scenarios: approved }).id);

// ---- report -------------------------------------------------------------
const wall = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n${"=".repeat(70)}`);
console.log(`${buildJob.name ?? "(unnamed)"} — ${buildJob.summary ?? ""}`);
console.log(`status ${buildJob.status} after ${buildJob.rounds.length} round(s), ${wall}s wall`);

const rounds = db
  .select()
  .from(generationEvents)
  .where(and(eq(generationEvents.runId, buildJob.id), eq(generationEvents.kind, "round")))
  .all()
  .sort((a, b) => a.seq - b.seq);

// The acceptance tests are written once, before round one, and handed to every round as fixed
// input the round's answer has no field for — so they are not in a round's `files`. Pull them
// out here so a written round dir is a complete bundle `validate-bundle` can check.
const [testsEvent] = db
  .select()
  .from(generationEvents)
  .where(and(eq(generationEvents.runId, buildJob.id), eq(generationEvents.kind, "write-tests")))
  .all();
const testFile = (testsEvent?.payload as { testFile?: string } | null)?.testFile ?? null;

for (const r of rounds) {
  const problems = (r.payload as RoundEventPayload | null)?.problems ?? [];
  console.log(
    `  round ${r.round}: ${r.status === "ok" ? "valid" : `${problems.length} problem(s)`}` +
      ` — ${r.inputTokens} in / ${r.outputTokens} out` +
      ` (${r.cachedInputTokens ?? 0} cached)`
  );
  if (r.status !== "ok") {
    for (const e of problems.slice(0, 8)) console.log(`      ${e}`);
  }
}

// Both runs — a generation is the draft phase plus the build phase, each its own `start()`.
const usageRows = db
  .select()
  .from(goofUsageEvents)
  .where(inArray(goofUsageEvents.runId, [draftJob.id, buildJob.id]))
  .all();

const totIn = usageRows.reduce((n, r) => n + (r.inputTokens ?? 0), 0);
const totOut = usageRows.reduce((n, r) => n + (r.outputTokens ?? 0), 0);
const totCached = usageRows.reduce((n, r) => n + (r.cachedInputTokens ?? 0), 0);
console.log(
  `\n${usageRows.length} metered calls this run: ${totIn} in / ${totOut} out (${totCached} cached)`
);

if (buildJob.problems?.length) {
  console.log(`\nunresolved problems:`);
  for (const p of buildJob.problems) console.log(`  ${p}`);
}
if (buildJob.scenarioProblems?.length) {
  console.log(`\nscenario problems:`);
  for (const p of buildJob.scenarioProblems) console.log(`  [${p.index}] ${p.reason}`);
}

// ---- artifacts --------------------------------------------------------
const slug = slugify(buildJob.name ?? "web-goof");
const outDir = args.out
  ? resolve(args.out)
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "generated", "web", slug);
await mkdir(outDir, { recursive: true });
await writeFile(
  join(outDir, "run.json"),
  JSON.stringify({ description, drafted, approved, job: buildJob, rounds }, null, 2),
  "utf8"
);
for (const a of rounds) {
  const roundDir = join(outDir, `round-${a.round}`);
  await mkdir(roundDir, { recursive: true });
  const files = (a.files ?? {}) as Record<string, string>;
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(roundDir, path)), { recursive: true });
    await writeFile(join(roundDir, path), contents, "utf8");
  }
  if (testFile && !("logic.test.ts" in files)) {
    await writeFile(join(roundDir, "logic.test.ts"), testFile, "utf8");
  }
}
console.log(`\nwritten to ${outDir}`);
if (buildJob.status !== "done") {
  console.log(
    `\nnot converged — inspect the last round with:\n` +
      `  pnpm --filter @goofs/runtime validate-bundle ${join(outDir, `round-${rounds.at(-1)?.round ?? 1}`)}` +
      ` --platform ${buildJob.platforms.includes("twitch") ? "twitch" : "none"}`
  );
}

process.exit(buildJob.status === "done" ? 0 : 1);

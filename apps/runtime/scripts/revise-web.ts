/**
 * Drives **step 13** headless — the web revision path with no browser.
 *
 * Given a goof instance and a sentence of feedback, runs `GenerationJobs.startRevision` the
 * way `POST /api/instances/:id/revise` does: triage the new sentence, rewrite the tests, edit
 * the running bundle, store version N+1, write the changelog. The instance is left where it
 * is — a real streamer promotes from the Versions panel.
 *
 *   pnpm --filter @goofs/runtime revise-web <instanceId> "<feedback>"
 *   pnpm --filter @goofs/runtime revise-web <instanceId> "<feedback>" --reasoning low
 *
 * Prints the new version, its changelog, and every round; writes the round artifacts under
 * --out (default apps/runtime/generated/revise/<instanceId>).
 */
import "../src/env";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import {
  generationEvents,
  generationRuns,
  goofDefinitionVersions,
  goofInstances,
} from "@goofs/db";
import type { ReasoningEffort } from "@goofs/llm";
import type { GenerationJob, RoundEventPayload } from "@goofs/types";
import { env } from "../src/env";
import { db } from "../src/db";
import { agentLoopTools, GenerationJobs } from "../src/goof/generation";
import { effort, settle } from "./lib/cli";

function usage(message: string): never {
  console.error(`${message}

  pnpm --filter @goofs/runtime revise-web <instanceId> "<feedback>" [options]

  --reasoning <e>        none | low | high — effort for the revise/repair rounds
  --tests-reasoning <e>  the same for the tests rewrite
  --attempts <n>         cap the repair loop at n model calls; --attempts 1 stops after
                         the first round so a failure can be inspected before paying more
  --out <dir>            where to write the round artifacts`);
  process.exit(2);
}

const argv = process.argv.slice(2);
let instanceId = "";
let feedback = "";
let out: string | null = null;
let reasoning: ReasoningEffort | null = null;
let testsReasoning: ReasoningEffort | null = null;
let attempts: number | null = null;
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--out") out = argv[++i] ?? usage("--out needs a directory");
  else if (arg === "--reasoning") reasoning = effort(arg, argv[++i]);
  else if (arg === "--tests-reasoning") testsReasoning = effort(arg, argv[++i]);
  else if (arg === "--attempts") {
    const n = Number(argv[++i]);
    if (!Number.isInteger(n) || n < 1) usage("--attempts needs a positive integer");
    attempts = n;
  } else if (arg.startsWith("--")) usage(`Unknown option ${arg}`);
  else if (!instanceId) instanceId = arg;
  else if (!feedback) feedback = arg;
  else usage("One instance id and one quoted feedback sentence.");
}
if (!instanceId || !feedback) usage("Need an instance id and a feedback sentence.");

const [instance] = db.select().from(goofInstances).where(eq(goofInstances.id, instanceId)).all();
if (!instance) usage(`No instance ${instanceId}`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const jobs = new GenerationJobs({
  db,
  goofsDir: env.goofsDir,
  cacheRoot: env.goofCacheDir,
  streamerId: env.streamerId,
  // v2 by default, same as `generate-web` and the runtime's own bootstrap. A revision is a
  // generation too — leaving it on the v1 path would make step 13 the one place the agent
  // loop and `edit_file` are never exercised.
  tools: agentLoopTools(),
  ...(reasoning ? { bundleReasoning: reasoning } : {}),
  ...(testsReasoning ? { testsReasoning } : {}),
  ...(attempts ? { maxAttempts: attempts } : {}),
});

async function waitForJob(id: string): Promise<GenerationJob> {
  return settle(() => jobs.get(id, instance.streamerId) as GenerationJob | undefined, new Set([
    "done", "blocked", "failed",
  ]));
}

const started = Date.now();
console.log(`instance ${instanceId} — definition ${instance.goofDefinitionId} v${instance.pinnedVersion}`);
console.log(`feedback: ${feedback}\n`);

const job = await waitForJob(
  jobs.startRevision({
    streamerId: instance.streamerId,
    definitionId: instance.goofDefinitionId,
    fromVersion: instance.pinnedVersion,
    feedback,
  }).id
);

const wall = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n${"=".repeat(70)}`);
console.log(`status ${job.status} after ${job.rounds.length} round(s), ${wall}s wall`);

if (job.status === "blocked") {
  console.log(`\nBLOCKED: ${job.triage?.reason ?? "(no reason)"}`);
  process.exit(1);
}
if (job.status !== "done") {
  console.log(`\n${job.error ?? job.problems?.join("\n") ?? "(no message)"}`);
  if (job.failingScenarios?.length) {
    console.log(`\nfailing scenarios:\n${job.failingScenarios.map((s) => `  ${s}`).join("\n")}`);
  }
  process.exit(1);
}

console.log(`\nnew version: v${job.revisedVersion} of ${job.definitionId}`);
const [newVersion] = db
  .select()
  .from(goofDefinitionVersions)
  .where(
    and(
      eq(goofDefinitionVersions.definitionId, job.definitionId!),
      eq(goofDefinitionVersions.version, job.revisedVersion!)
    )
  )
  .all();
console.log(`changelog:`);
for (const line of newVersion?.changelog ?? ["(none)"]) console.log(`  - ${line}`);

const [run] = db.select().from(generationRuns).where(eq(generationRuns.id, job.id)).all();
console.log(`\nrun basis: ${JSON.stringify(run?.basis)} — outcome ${run?.outcome}`);

const [after] = db.select().from(goofInstances).where(eq(goofInstances.id, instanceId)).all();
console.log(
  `instance still pinned to v${after.pinnedVersion} — ${after.pinnedVersion === instance.pinnedVersion ? "unchanged, as expected" : "MOVED (unexpected)"}`
);

const rounds = db
  .select()
  .from(generationEvents)
  .where(and(eq(generationEvents.runId, job.id), eq(generationEvents.kind, "round")))
  .all()
  .sort((a, b) => a.seq - b.seq);
for (const r of rounds) {
  const problems = (r.payload as RoundEventPayload | null)?.problems ?? [];
  console.log(
    `  round ${r.round}: ${r.status === "ok" ? "valid" : `${problems.length} problem(s)`}` +
      ` — ${r.inputTokens} in / ${r.outputTokens} out`
  );
  if (r.status !== "ok") for (const e of problems.slice(0, 8)) console.log(`      ${e}`);
}

const outDir = out
  ? resolve(out)
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "generated", "revise", instanceId);
await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, "run.json"), JSON.stringify({ instanceId, feedback, job, rounds }, null, 2), "utf8");
for (const r of rounds) {
  const roundDir = join(outDir, `round-${r.round}`);
  await mkdir(roundDir, { recursive: true });
  for (const [path, contents] of Object.entries((r.files ?? {}) as Record<string, string>)) {
    await mkdir(dirname(join(roundDir, path)), { recursive: true });
    await writeFile(join(roundDir, path), contents, "utf8");
  }
}
console.log(`\nwritten to ${outDir}`);
process.exit(0);

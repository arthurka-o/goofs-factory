/**
 * Running a build and running a chat turn: call the harness, then do the half the harness never
 * does — store a version, leave the instance pinned, and settle the job.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { goofDefinitionVersions, type Db, type GoofDefinitionRow } from "@goofs/db";
import type { Harness, IconPalette, IconStock, SessionInput } from "@goofs/harness";
import type { Problem, RunOutcome, SubmittedScenario, TriageReport } from "@goofs/types";
import type { ChatBasis, LoggedRun, RunLog } from "./generation-log";
import type { TrackedJob } from "./jobs";
import { definitionScenarios } from "../goof/library";
import { BundleCompileError } from "../goof/loader";
import { storeGoofBundle, storeGoofVersion } from "../goof/seed";
import { drawGoofIcon } from "./goof-icon";

export interface RunDeps {
  db: Db;
  /** Where compiled bundles are cached — the loader's, and so the manager's. */
  cacheRoot: string;
  harness: Harness;
  /** The stock and palette an icon is drawn from; the same ones every other mark uses. */
  icon: { stock: IconStock; palette: IconPalette };
}

export interface RunContext {
  /** Mutated in place: the job map holds this object, so a poll sees the run as it goes. */
  job: TrackedJob;
  run: LoggedRun;
  deps: RunDeps;
  log: RunLog;
  signal: AbortSignal;
  /** The sentences the streamer approved, `edited` flags and all. Absent on the drafting call. */
  submitted?: SubmittedScenario[];
}

export interface ChatContext extends RunContext {
  basis: ChatBasis;
  definition: GoofDefinitionRow;
}

/** The draft-and-approve pause lives in the browser; a job holding a pending stall would lose the sentences on every restart. */
export async function runBuild(ctx: RunContext): Promise<void> {
  const { job, deps, signal } = ctx;

  try {
    ctx.log.start(ctx.run);
    // The build started from these, so the screen shows them whether it stops, fails or finishes.
    if (ctx.submitted) job.scenarios = ctx.submitted.map(({ text, outward }) => ({ text, outward }));

    const result = await deps.harness.build({
      description: job.description,
      platforms: job.platforms,
      signal,
      emit: (event) => ctx.log.event(ctx.run, event),
      ...(ctx.submitted ? { scenarios: ctx.submitted } : {}),
      ...(job.overridden ? { override: true } : {}),
    });
    if (signal.aborted) return cancel(ctx);

    if (result.outcome === "blocked") {
      job.status = "blocked";
      job.triage = result.report;
      return settle(ctx, "refused");
    }

    if (result.outcome === "scenarios") {
      job.status = "scenarios";
      job.scenarios = result.scenarios;
      if (result.problems) job.scenarioProblems = result.problems;
      return settle(ctx, "drafted");
    }

    if (result.outcome === "failed") {
      failed(job, result);
      return settle(ctx, result.stuck ? "failed-stuck" : "failed-nonconvergent");
    }

    const stored = await storeGoofBundle(
      { db: deps.db, streamerId: job.streamerId, cacheRoot: deps.cacheRoot },
      result.files,
      {
        definitionId: `def-${randomUUID()}`,
        instanceId: `inst-${randomUUID()}`,
        name: result.name,
        // The streamer's own words, not the model's summary: this is what a later chat turn
        // amends, and what a regeneration months from now starts from.
        description: job.description,
        origin: "generated",
        visibility: "private",
        platforms: job.platforms,
        spec: {
          description: job.description,
          platforms: job.platforms,
          scenarios: result.scenarios,
          ...(job.overridden ? { overridden: true } : {}),
        },
      }
    );

    // A goof's mark is part of the goof: drawn from the sentences it was built on, and stored
    // beside them. A failed draw is logged and the build still succeeds.
    await drawGoofIcon(
      { db: deps.db, harness: deps.harness, ...deps.icon },
      {
        definitionId: stored.definitionId,
        name: result.name,
        description: job.description,
        scenarios: result.scenarios,
        signal,
        emit: (event) => ctx.log.event(ctx.run, event),
      }
    );

    job.status = "done";
    job.scenarios = result.scenarios;
    job.caveats = result.caveats;
    job.result = {
      definitionId: stored.definitionId,
      instanceId: stored.instanceId,
      name: result.name,
      summary: result.summary,
    };
    settle(ctx, "built", stored.definitionId);
  } catch (err) {
    fail(ctx, err);
  }
}

/** A file-changing turn creates version N+1; it does not repin the instance, so a shared goof cannot change under a live stream. */
export async function runChat(ctx: ChatContext): Promise<void> {
  const { job, deps, signal, basis, definition } = ctx;

  try {
    ctx.log.start(ctx.run);
    const [version] = deps.db
      .select({ files: goofDefinitionVersions.files })
      .from(goofDefinitionVersions)
      .where(
        and(
          eq(goofDefinitionVersions.definitionId, basis.definitionId),
          eq(goofDefinitionVersions.version, basis.fromVersion)
        )
      )
      .limit(1)
      .all();
    if (!version) {
      throw new Error(`No version ${basis.fromVersion} of ${basis.definitionId}`);
    }

    const previous = definitionScenarios(deps.db, basis.definitionId);
    const input: SessionInput = {
      files: version.files,
      description: definition.description,
      platforms: definition.platforms,
      scenarios: previous,
      history: ctx.log.chat(basis.instanceId),
      testsEditable: true,
      signal,
      emit: (event) => ctx.log.event(ctx.run, event),
      ...(job.overridden ? { override: true } : {}),
    };
    const session = deps.harness.open(input);

    const turn = await session.say(job.description);
    if (signal.aborted) return cancel(ctx);

    if (turn.outcome === "refused") {
      job.status = "blocked";
      job.triage = refusal(turn.reason, turn.overridable, turn.missing);
      return settle(ctx, "refused");
    }

    if (turn.outcome === "failed") {
      failed(job, turn);
      return settle(ctx, turn.stuck ? "failed-stuck" : "failed-nonconvergent");
    }

    job.status = "done";
    // An answer, not a change: nothing to store, and so no version and no changelog.
    if (!turn.changed) return settle(ctx, "answered");

    // Best-effort, and before the store rather than after: the changelog is written by the insert
    // that creates the version, so a version row is never rewritten to add one.
    let changelog: string[] = [];
    try {
      changelog = (
        await deps.harness.changelog({
          scenarios: turn.scenarios,
          feedback: job.description,
          reply: turn.reply,
          signal,
          emit: (event) => ctx.log.event(ctx.run, event),
        })
      ).lines;
    } catch (err) {
      if (signal.aborted) return cancel(ctx);
      console.warn(`[chat] ${job.id}: no changelog — ${describe(err)}`);
    }

    const stored = await storeGoofVersion(
      { db: deps.db, streamerId: job.streamerId, cacheRoot: deps.cacheRoot },
      turn.files,
      {
        definitionId: basis.definitionId,
        name: definition.name,
        description: definition.description,
        kind: definition.kind,
        origin: definition.origin,
        visibility: definition.visibility,
        platforms: definition.platforms,
        // Carries the sentences the turn returned, which `storeGoofVersion` also writes to the
        // definition's living copy — what the next turn starts from.
        spec: {
          description: definition.description,
          platforms: definition.platforms,
          scenarios: turn.scenarios,
        },
        parentVersion: basis.fromVersion,
        ...(changelog.length > 0 ? { changelog } : {}),
      }
    );

    // The goof's meaning moved with the new version, so the mark moves with it.
    await drawGoofIcon(
      { db: deps.db, harness: deps.harness, ...deps.icon },
      {
        definitionId: basis.definitionId,
        name: definition.name,
        description: definition.description,
        scenarios: turn.scenarios,
        signal,
        emit: (event) => ctx.log.event(ctx.run, event),
      }
    );

    job.result = {
      definitionId: stored.definitionId,
      instanceId: basis.instanceId,
      version: stored.version,
      ...(changelog.length > 0 ? { changelog } : {}),
    };
    settle(ctx, "revised", stored.definitionId);
  } catch (err) {
    fail(ctx, err);
  }
}

/** A chat refusal as the screen presents it: the reason, and whether "do it anyway" is offered. */
function refusal(reason: string, overridable: boolean, missing?: string): TriageReport {
  return {
    outcome: overridable ? "cannot_build" : "will_not_build",
    reason,
    ...(missing !== undefined ? { missing } : {}),
    overridable,
  };
}

/** Stuck means the harness returned identical problems twice, so the failure is ours, not the streamer's wording. */
function failed(
  job: TrackedJob,
  result: { problems: Problem[]; stuck: boolean; failingScenarios: string[] }
): void {
  job.status = "failed";
  job.problems = result.problems;
  job.stuck = result.stuck;
  job.failingScenarios = result.stuck ? [] : result.failingScenarios;
  if (result.stuck) {
    job.error = "That failed on our side, not because of anything you wrote. Try again.";
  }
}

function fail(ctx: RunContext, err: unknown): void {
  const { job, signal } = ctx;
  if (signal.aborted) return cancel(ctx);

  job.status = "failed";
  if (err instanceof BundleCompileError) {
    // The checks said the files were right and the real loader disagreed: a hole in the checks,
    // reported as its own outcome rather than folded into the run that got this far.
    job.error = "The bundle passed its checks and then failed to compile.";
    job.problems = err.problems.map((message) => ({ file: "", line: 0, message }));
    console.error(`[run] ${job.id} failed to compile`, err);
    return settle(ctx, "failed-compile");
  }

  job.error = describe(err);
  console.error(`[run] ${job.id} failed`, err);
  settle(ctx, "failed-error");
}

/** The streamer pressed Stop. Nothing went wrong, so this is not a failure. */
function cancel(ctx: RunContext): void {
  ctx.job.status = "cancelled";
  settle(ctx, "cancelled");
}

function settle(ctx: RunContext, outcome: RunOutcome, definitionId?: string): void {
  ctx.job.finishedAt = Date.now();
  ctx.log.finish(ctx.run, {
    outcome,
    definitionId,
    overridden: ctx.job.overridden === true,
  });
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

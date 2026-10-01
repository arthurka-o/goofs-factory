import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { codegenTools, DEFAULT_MAX_ATTEMPTS } from "@goofs/codegen";
import { resolveLlmProvider, type LlmProvider, type LlmRole, type ReasoningEffort } from "@goofs/llm";
import { generationEvents, goofDefinitions, type Db } from "@goofs/db";
import type {
  GenerationEventPayload,
  GenerationJob,
  GenerationOrigin,
  PlatformId,
  SubmittedScenario,
  ToolEventPayload,
  ToolEventView,
} from "@goofs/types";
import type { CodegenTool } from "@goofs/codegen";
import { canReviseInPlace } from "./library";
import { DbGenerationLog, type GenerationLog } from "./generationLog";
import { runGeneration, runRevision, resolveProviders } from "./generationRun";
import { GenerationUnavailableError } from "./errors";
import { assertWithinTokenBudget } from "../limits";

/**
 * The wire shape plus the two fields the browser has no business seeing.
 *
 * Split rather than sent whole: `streamerId` is what the concurrency guard keys on, so it has
 * to be on the job, and it is also the only field on it that identifies a person. Keeping the
 * public type in `@goofs/types` and widening it here means the route cannot leak it by
 * forgetting to — `toJobView` is the only way out.
 */
export interface TrackedJob extends GenerationJob {
  streamerId: string;
  /**
   * The scenarios exactly as submitted, `edited` flags and all.
   *
   * `GenerationJob.scenarios` is what the screen renders and carries no flags; this is what
   * decides which sentences the second pass judges, and it is nobody's business but this
   * class's — a browser that could see it could also read which of its own edits were noticed.
   */
  submitted: SubmittedScenario[];
}

export function toJobView(job: TrackedJob): GenerationJob {
  const { streamerId: _streamerId, submitted: _submitted, ...view } = job;
  return view;
}

export interface GenerationDeps {
  db: Db;
  /** Repo-root `goofs/` directory, used to load the worked example. */
  goofsDir: string;
  /**
   * Where compiled bundles are cached on disk. Held by both the loader and the manager, so
   * the runtime passes one through to both.
   */
  cacheRoot: string;
  /** Fallback streamer when the caller does not name one. */
  streamerId: string;
  /**
   * Test seam: pick the LLM provider here rather than resolving from env. `generate-web` is
   * the one caller, used to inject the scripted provider into the suite.
   */
  resolveProvider?: (role?: LlmRole) => LlmProvider;
  /**
   * Overrides for the two reasoning dials, in the same spirit as `resolveProvider`: a
   * measurement lever, not something a deployment sets. The web app never passes these — the
   * settings that ship live on `BUNDLE_REASONING` / `TESTS_REASONING` in `@goofs/codegen`.
   * `generate-web --reasoning` is the one caller, so a round's effort can be measured on the
   * web path the way `generate-goof --reasoning` measures it on the CLI path.
   */
  bundleReasoning?: ReasoningEffort;
  testsReasoning?: ReasoningEffort;
  /**
   * Total model calls the repair loop may make — the generation plus the rounds after it.
   * Same spirit as the reasoning dials: a measurement/debugging lever, never set by the web
   * app (which gets `DEFAULT_MAX_ATTEMPTS`). `generate-web --attempts 1` is the one caller,
   * for stopping after the first round to inspect a failure before paying for the rest.
   */
  maxAttempts?: number;
  /**
   * Where a run's history is written — `generation_runs`, `generation_events`, and the
   * `goof_usage_events` rows that pair with a model call. Overridable so a test can inspect
   * what was logged; defaults to the real `DbGenerationLog` over `deps.db`.
   */
  log?: GenerationLog;
  /** Recorded on the run row. `generate-web` is still `"web"` — it drives the same path. */
  origin?: GenerationOrigin;
  /**
   * v2 only: tools the codegen path exposes to the model on every round. Empty (the v1
   * default) means `runAgent` is not used and rounds fall through to the v1 one-shot
   * `provider.generateObject` path. Every caller in this app passes `agentLoopTools()`.
   */
  tools?: CodegenTool[];
}

/**
 * The `tools` a `GenerationJobs` should be built with, from one env var.
 *
 * v2 is the default: the agent loop plus `@goofs/codegen`'s registry on every codegen call.
 * `GOOF_AGENT_LOOP=off` returns an empty list, which is what drops a run back to the v1
 * one-shot path — the A/B lever the benchmark exists to pull.
 *
 * **One function rather than the check at each of the three construction sites.** It was the
 * check at only one of them: the runtime passed the registry and both `*-web` scripts did not,
 * so a battery run through `generate-web` measured v1 while the file it was diffed against was
 * named `v2-first-shot`. Nothing in the run said so, because nothing about a v1 run is visible
 * from outside — it produces bundles, it just does not consult a tool.
 *
 * Reads `process.env` rather than `env` on purpose: `GenerationDeps` is constructed in tests
 * with no environment at all, and the two CLI scripts import `../src/env` themselves.
 */
export function agentLoopTools(): CodegenTool[] {
  return process.env.GOOF_AGENT_LOOP === "off" ? [] : codegenTools;
}

/** Finished jobs kept only long enough for a poll to find them after a redirect. */
const JOB_TTL_MS = 30 * 60 * 1000;

/**
 * Owns the in-memory generation-job map and the public lifecycle (`start`, `startRevision`,
 * `get`, `running`). The actual run — drafting, approving, building — lives in
 * `generationRun.ts` and is invoked fire-and-forget from `start`/`startRevision`. This class
 * is therefore thin on purpose: it does the bookkeeping, then hands off.
 */
export class GenerationJobs {
  private readonly jobs = new Map<string, TrackedJob>();
  /**
   * One abort controller per running job. Set when the job starts, deleted by `prune` once
   * the job has been terminal long enough to be evicted from the in-memory map. The
   * controller's signal is threaded into `runGeneration` / `runRevision`, where the run
   * loop checks it between phases — vendor calls in flight when the streamer hits Stop
   * finish on the vendor side (already billed), but the next phase never starts.
   */
  private readonly cancelers = new Map<string, AbortController>();
  private readonly log: GenerationLog;
  private readonly origin: GenerationOrigin;

  constructor(private readonly deps: GenerationDeps) {
    this.log = deps.log ?? new DbGenerationLog(deps.db);
    this.origin = deps.origin ?? "web";
  }

  /**
   * The job, if `requestingStreamerId` owns it.
   *
   * **The streamer id is a required argument rather than an optional filter**, and that is the
   * whole point. This method is what every HTTP route resolves a job through, so making the
   * check impossible to skip at the type level is what stops the next route from repeating the
   * defect this one carried for two months: a poll returned any job to any caller, because the
   * only question it asked was whether the id was in the map. A future `extend`/`restart` route
   * cannot call it without saying whose job it wants, and cannot forget to check.
   *
   * A mismatch reads as **absent**, exactly as `cancel` reports it, rather than as a 403: a
   * distinct "forbidden" status would confirm the id exists, which turns a route into an
   * oracle for enumerating other people's generations — a job id is a UUID, but so is every
   * other thing this box would rather not be asked about.
   *
   * In-process callers that legitimately have no streamer to name — the `generate-web` and
   * `revise-web` scripts, which own the map they are polling — pass the id their jobs were
   * started under, which is the same claim they are making.
   */
  get(id: string, requestingStreamerId: string): TrackedJob | undefined {
    const job = this.jobs.get(id);
    if (!job || job.streamerId !== requestingStreamerId) return undefined;
    return job;
  }

  /**
   * The tool rows a run's agent loop wrote, oldest first.
   *
   * Two rows per invocation — the call before the tool runs, the result after — which is what
   * `buildToolEventCallback` writes under `kind: "tool-call"` / `"tool-result"`. A job id *is*
   * the run id, so this is a lookup on the same key the rest of the log uses; no join, and no
   * path where a job could show one run's steps over another's.
   *
   * **A query rather than a buffer, deliberately.** The rows are already durable, so there is no
   * second copy to keep in step with the loop, and a run survives a `tsx watch` restart with its
   * history intact — which is the same property that makes the History section possible without
   * this endpoint. It is also why the read is cheap enough to poll: `seq` is indexed per run, and
   * a poll after the run has finished returns the same bounded set every time.
   *
   * Ownership is *not* checked here, because the route that calls this already resolved the job
   * through `get` with the requesting streamer's id — this is only ever reached behind a job the
   * caller was handed. `cancel` is the other method that checks, for the same reason: a route
   * reachable by id alone with no prior resolution.
   */
  toolEvents(id: string): ToolEventView[] {
    const rows = this.deps.db
      .select({
        kind: generationEvents.kind,
        round: generationEvents.round,
        payload: generationEvents.payload,
      })
      .from(generationEvents)
      .where(
        and(
          eq(generationEvents.runId, id),
          inArray(generationEvents.kind, ["tool-call", "tool-result"])
        )
      )
      .orderBy(generationEvents.seq)
      .all();

    return rows.flatMap((row) => {
      const payload = asToolPayload(row.payload);
      if (payload === null) return [];
      return [
        {
          kind: row.kind === "tool-call" ? ("tool-call" as const) : ("tool-result" as const),
          round: row.round,
          payload,
        },
      ];
    });
  }

  /**
   * Signals a running job to stop. Idempotent: cancelling a job that is already terminal
   * reports the terminal state rather than calling `abort` again, since the run loop is no
   * longer listening.
   *
   * Ownership is enforced here rather than in the HTTP layer: a streamer asking to cancel
   * another streamer's job is told "not found" rather than "not yours", so a route probe
   * cannot enumerate job ids.
   */
  cancel(
    id: string,
    requestingStreamerId: string
  ): { ok: boolean; reason?: string } {
    const job = this.jobs.get(id);
    if (!job || job.streamerId !== requestingStreamerId) {
      return { ok: false, reason: "not found" };
    }
    if (job.finishedAt !== undefined) {
      return { ok: false, reason: "already finished" };
    }
    const canceler = this.cancelers.get(id);
    if (!canceler) {
      // A running job without a canceler is a wiring bug, but it is not a crash: the run loop
      // still finishes on its own, and the caller is told the cancel did not happen.
      return { ok: false, reason: "no canceler" };
    }
    if (canceler.signal.aborted) return { ok: true };
    canceler.abort();
    return { ok: true };
  }

  /**
   * One generation at a time per streamer.
   *
   * Not a scaling decision — it is the only thing standing between a double-clicked button and
   * two paid generations of the same description. The flow has no queue and wants none: a
   * streamer mid-setup who submitted twice meant to submit once.
   */
  running(streamerId: string): TrackedJob | undefined {
    for (const job of this.jobs.values()) {
      if (job.streamerId === streamerId && job.status === "running") return job;
    }
    return undefined;
  }

  /**
   * `override` is the streamer answering a triage refusal with "build it anyway", and it
   * lands on the job as `overridden` — public, because the browser is what carries it across
   * the two calls and onto the spec of whatever gets built.
   *
   * It exists because the expensive mistake this gate can make is a wrong no. A streamer whose
   * goof needs three repair rounds is still building something; a streamer told no is out of
   * the flow entirely, and nothing downstream ever learns it was wrong. So the last word is
   * theirs — but only over *cannot build*. A policy refusal the streamer can wave away is not
   * a policy, which is why `TriageReport.overridable` is decided here and not by the screen.
   *
   * `scenarios` is which of the two phases this is. Without them the job drafts sentences and
   * stops for the streamer to read; with them it builds what they approved. **The pause between
   * the two lives in the browser**, not in a job here: a job holding a human stall would be
   * lost by every `tsx watch` restart, taking sentences that were paid for with it.
   */
  start(
    description: string,
    options: {
      streamerId?: string;
      override?: boolean;
      scenarios?: SubmittedScenario[];
      /** The step-0 platform pick. Defaults to Twitch — the only option in v1. */
      platforms?: PlatformId[];
    } = {}
  ): TrackedJob {
    const streamerId = options.streamerId ?? this.deps.streamerId;
    const existing = this.running(streamerId);
    if (existing) {
      throw new GenerationUnavailableError(
        `A goof is already being generated (job ${existing.id}). Wait for it to finish.`
      );
    }

    // Daily token budget — per-streamer first (the message a streamer can act on), then
    // platform-wide (the message that means "come back tomorrow"). Both throw 409. A failed
    // check here costs nothing; the alternative — letting a generation start and discovering
    // the cap after round one — would have billed at least one triage call already.
    assertWithinTokenBudget(this.deps.db, streamerId);

    const { provider, draftWith } = resolveProviders(this.deps);

    this.prune();

    const submitted = options.scenarios ?? [];

    const job: TrackedJob = {
      id: randomUUID(),
      streamerId,
      description,
      platforms: options.platforms ?? ["twitch"],
      status: "running",
      round: 1,
      maxRounds: DEFAULT_MAX_ATTEMPTS,
      rounds: [],
      startedAt: Date.now(),
      ...(options.override === true ? { overridden: true } : {}),
      submitted,
    };
    this.jobs.set(job.id, job);

    const canceler = new AbortController();
    this.cancelers.set(job.id, canceler);

    // Deliberately not awaited: the caller is an HTTP handler that has to answer now.
    void runGeneration({
      job,
      deps: this.deps,
      log: this.log,
      origin: this.origin,
      provider,
      draftWith,
      signal: canceler.signal,
    });

    return job;
  }

  /**
   * Step 13 — a revision. The streamer's feedback becomes a new approved sentence, and the
   * pipeline edits the running bundle rather than writing a new one.
   *
   * `definitionId` must be one the streamer may revise in place — a private definition they
   * authored or forked. A library goof is forked first (`POST /instances/:id/fork`), which is
   * the web layer's job; `startRevision` refuses a definition it is not allowed to version.
   *
   * On success the run writes **version N+1 into the same definition** and stops. The instance
   * is not repinned — the streamer promotes from the Versions panel — so the job ends with
   * `definitionId` and `revisedVersion` set, not `instanceId`.
   */
  startRevision(params: {
    streamerId: string;
    definitionId: string;
    fromVersion: number;
    feedback: string;
  }): TrackedJob {
    const existing = this.running(params.streamerId);
    if (existing) {
      throw new GenerationUnavailableError(
        `A goof is already being generated (job ${existing.id}). Wait for it to finish.`
      );
    }

    const [definition] = this.deps.db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, params.definitionId))
      .limit(1)
      .all();
    if (!definition) {
      throw new GenerationUnavailableError(`No goof definition ${params.definitionId}.`);
    }
    if (!canReviseInPlace(definition, params.streamerId)) {
      throw new GenerationUnavailableError(
        "This goof is from the library. Make your own copy of it first, then change that."
      );
    }

    // Same daily-budget gate as a fresh build. A revision that fails this check never spends
    // its first LLM call.
    assertWithinTokenBudget(this.deps.db, params.streamerId);

    const { provider, draftWith } = resolveProviders(this.deps);

    this.prune();

    const job: TrackedJob = {
      id: randomUUID(),
      streamerId: params.streamerId,
      description: params.feedback,
      platforms: definition.platforms,
      status: "running",
      round: 1,
      maxRounds: DEFAULT_MAX_ATTEMPTS,
      rounds: [],
      startedAt: Date.now(),
      submitted: [],
    };
    this.jobs.set(job.id, job);

    const canceler = new AbortController();
    this.cancelers.set(job.id, canceler);

    void runRevision(
      {
        job,
        deps: this.deps,
        log: this.log,
        origin: this.origin,
        provider,
        draftWith,
        signal: canceler.signal,
      },
      {
        definitionId: params.definitionId,
        fromVersion: params.fromVersion,
        definitionName: definition.name,
        livingDescription: definition.description,
        origin: definition.origin,
        visibility: definition.visibility,
        kind: definition.kind,
        platforms: definition.platforms,
      }
    );

    return job;
  }

  private prune(): void {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of this.jobs) {
      if (job.finishedAt !== undefined && job.finishedAt < cutoff) {
        this.jobs.delete(id);
        // Cancelers are scoped to running jobs: once the job is terminal and old enough to
        // evict, its signal has no listeners either, and the entry is dead weight.
        this.cancelers.delete(id);
      }
    }
  }
}

/**
 * Narrows the `payload` column — typed as the union of every event's payload — to this one.
 *
 * The `kind` on the row already says `tool-call` or `tool-result`, so a body that is not a
 * tool payload means the two disagree: a row written by something other than the agent loop.
 * Dropping it is the right answer rather than coercing it, because the fields the timeline
 * renders (`name`, `t`, `ok`) are exactly the ones that would be missing — a step with no name
 * on it is worse than a step that is not there.
 */
function asToolPayload(
  payload: GenerationEventPayload | null
): ToolEventPayload | null {
  if (payload === null || typeof payload !== "object") return null;
  const candidate = payload as Partial<ToolEventPayload>;
  if (typeof candidate.name !== "string") return null;
  if (typeof candidate.t !== "number") return null;
  if (typeof candidate.ok !== "boolean") return null;
  return candidate as ToolEventPayload;
}

// Re-export so callers that already pull from `@goofs/runtime/src/goof/generation` do not need
// to know about the split.
export type { ReasoningEffort };

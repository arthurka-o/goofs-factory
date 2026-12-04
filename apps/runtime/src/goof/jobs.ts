/**
 * The jobs in flight: one `RunJob` and one `AbortController` each, in memory.
 *
 * Every read takes the requesting streamer and reports a mismatch as absent rather than
 * forbidden — a 403 would confirm the id exists. One job at a time per streamer is the only thing
 * between a double-clicked button and two paid runs of the same description.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { goofDefinitions, type GoofDefinitionRow } from "@goofs/db";
import type { PlatformId } from "@goofs/goof-sdk";
import type { ChatTurn, RunEvent, RunJob, SubmittedScenario } from "@goofs/types";
import { assertWithinTokenBudget } from "../limits";
import { GenerationUnavailableError } from "./errors";
import { RunLog, type ChatBasis, type LoggedRun } from "./generationLog";
import { canReviseInPlace } from "./library";
import { runBuild, runChat, type RunDeps } from "./runs";

/** Finished jobs kept only long enough for a poll to find them after a redirect. */
const JOB_TTL_MS = 30 * 60 * 1000;

/** The wire shape plus the one field a browser has no business seeing. */
export interface TrackedJob extends RunJob {
  streamerId: string;
  /** On `RunJob` in the contracts; declared here too because this branch predates that commit. */
  stuck?: boolean;
}

export function jobView(job: TrackedJob): RunJob {
  const { streamerId: _streamerId, ...view } = job;
  return view;
}

export class RunJobs {
  private readonly jobs = new Map<string, { job: TrackedJob; controller: AbortController }>();
  private readonly log: RunLog;

  constructor(private readonly deps: RunDeps) {
    this.log = new RunLog(deps.db);
  }

  /** `POST /goofs`. Without `scenarios` the job drafts sentences and stops for the streamer. */
  start(params: {
    streamerId: string;
    description: string;
    platforms: PlatformId[];
    override?: boolean;
    scenarios?: SubmittedScenario[];
  }): RunJob {
    this.claim(params.streamerId);

    const job: TrackedJob = {
      id: randomUUID(),
      kind: "build",
      status: "running",
      streamerId: params.streamerId,
      startedAt: Date.now(),
      description: params.description,
      platforms: params.platforms,
      ...(params.override === true ? { overridden: true } : {}),
    };
    const signal = this.track(job);

    void runBuild({
      job,
      run: runOf(job),
      deps: this.deps,
      log: this.log,
      signal,
      ...(params.scenarios && params.scenarios.length > 0 ? { submitted: params.scenarios } : {}),
    });
    return jobView(job);
  }

  /** `POST /instances/:id/chat`. The caller has already resolved the instance. */
  startChat(params: {
    streamerId: string;
    instanceId: string;
    definitionId: string;
    fromVersion: number;
    text: string;
    /** "Do it anyway": the answer to a refusal the platform offered it for, and to nothing else. */
    override?: boolean;
  }): RunJob {
    const definition = this.definition(params.definitionId);
    // A version is the streamer's to write only on a definition they own: a library goof is
    // shared, so "Customize" forks it and the chat happens on the copy.
    if (!canReviseInPlace(definition, params.streamerId)) {
      throw new GenerationUnavailableError(
        "This goof is from the library. Make your own copy of it first, then change that."
      );
    }
    // A policy refusal is not the streamer's to wave away, so an override is honoured only when
    // the turn before it was refused with "do it anyway" on offer.
    if (params.override === true && !this.overridable(params.instanceId)) {
      throw new GenerationUnavailableError("There is no refusal here to build past. Send it again.");
    }
    this.claim(params.streamerId);

    const basis: ChatBasis = {
      instanceId: params.instanceId,
      definitionId: params.definitionId,
      fromVersion: params.fromVersion,
    };
    const job: TrackedJob = {
      id: randomUUID(),
      kind: "chat",
      status: "running",
      instanceId: params.instanceId,
      streamerId: params.streamerId,
      startedAt: Date.now(),
      description: params.text,
      platforms: definition.platforms,
      ...(params.override === true ? { overridden: true } : {}),
    };
    const signal = this.track(job);

    void runChat({ job, run: runOf(job, basis), deps: this.deps, log: this.log, signal, basis, definition });
    return jobView(job);
  }

  /** The job, if `streamerId` owns it. A mismatch reads as absent, exactly as `cancel` reports it. */
  get(id: string, streamerId: string): RunJob | undefined {
    const entry = this.jobs.get(id);
    return entry && entry.job.streamerId === streamerId ? jobView(entry.job) : undefined;
  }

  /** Every event the run has written so far. Reached only behind a job the caller was handed. */
  events(id: string): RunEvent[] {
    return this.log.events(id);
  }

  /** The visible chat of an instance, oldest first. */
  history(instanceId: string): ChatTurn[] {
    return this.log.chat(instanceId);
  }

  /**
   * Signals a running job to stop. The harness aborts at its next boundary — a vendor call already
   * in flight still finishes and bills, which a cancellation does not pretend otherwise.
   */
  cancel(id: string, streamerId: string): { ok: boolean; reason?: string } {
    const entry = this.jobs.get(id);
    if (!entry || entry.job.streamerId !== streamerId) return { ok: false, reason: "not found" };
    if (entry.job.finishedAt !== undefined) return { ok: false, reason: "already finished" };
    entry.controller.abort();
    return { ok: true };
  }

  private claim(streamerId: string): void {
    this.prune();
    for (const { job } of this.jobs.values()) {
      if (job.streamerId === streamerId && job.status === "running") {
        throw new GenerationUnavailableError(
          `A goof is already being generated (job ${job.id}). Wait for it to finish.`
        );
      }
    }
    // Checked before a token is spent: discovering the cap after round one would have billed it.
    assertWithinTokenBudget(this.deps.db, streamerId);
  }

  /** Whether this instance's last chat turn was refused with "do it anyway" on offer. */
  private overridable(instanceId: string): boolean {
    let last: TrackedJob | undefined;
    for (const { job } of this.jobs.values()) {
      if (job.kind === "chat" && job.instanceId === instanceId) last = job;
    }
    return last?.status === "blocked" && last.triage?.overridable === true;
  }

  private track(job: TrackedJob): AbortSignal {
    const controller = new AbortController();
    this.jobs.set(job.id, { job, controller });
    return controller.signal;
  }

  private definition(definitionId: string): GoofDefinitionRow {
    const [row] = this.deps.db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, definitionId))
      .limit(1)
      .all();
    if (!row) throw new GenerationUnavailableError(`No goof definition ${definitionId}.`);
    return row;
  }

  private prune(): void {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, { job }] of this.jobs) {
      if (job.finishedAt !== undefined && job.finishedAt < cutoff) this.jobs.delete(id);
    }
  }
}

function runOf(job: TrackedJob, basis?: ChatBasis): LoggedRun {
  return {
    runId: job.id,
    streamerId: job.streamerId,
    description: job.description,
    ...(basis ? { basis } : {}),
  };
}

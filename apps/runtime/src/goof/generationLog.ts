import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  generationEvents,
  generationRuns,
  type Db,
} from "@goofs/db";
import type { LlmUsage } from "@goofs/llm";
import type {
  ChatTurn,
  GenerationEventKind,
  GenerationEventPayload,
  GenerationEventStatus,
  GenerationOrigin,
  GenerationOutcome,
  RunEvent,
} from "@goofs/types";
import { recordPreInstallUsage } from "./usage";

/* --------------------------------------------------------------------------------------- */
/* The run log                                                                                */
/* --------------------------------------------------------------------------------------- */

/**
 * A run's history, in the two tables that already hold it.
 *
 * One row per `RunEvent` in `generation_events`, and one `goof_usage_events` row per event that
 * carries usage — a gate that spends unrecorded money is the same bug as a round that does. The
 * whole event is the row's `payload`, so `GET /goofs/jobs/:id` hands the web back the list it was
 * given; the envelope columns are what a query reads. The column's declared type is still the old
 * `GenerationEventPayload`, hence the casts at the boundary.
 */

/** What a chat run started from: the instance it was typed into, and the version that instance ran. */
export interface ChatBasis {
  instanceId: string;
  definitionId: string;
  fromVersion: number;
}

export interface LoggedRun {
  runId: string;
  streamerId: string;
  description: string;
  basis?: ChatBasis;
}

export class RunLog {
  constructor(private readonly db: Db) {}

  start(run: LoggedRun): void {
    this.db
      .insert(generationRuns)
      .values({
        id: run.runId,
        streamerId: run.streamerId,
        description: run.description,
        // `instanceId` is what `chat()` finds a run by; the column's type predates it.
        basis: (run.basis ?? null) as { definitionId: string; fromVersion: number } | null,
      })
      .run();
  }

  event(run: LoggedRun, event: RunEvent): void {
    const usage = "usage" in event ? event.usage : undefined;

    this.db
      .insert(generationEvents)
      .values({
        id: randomUUID(),
        runId: run.runId,
        seq: this.nextSeq(run.runId),
        kind: event.kind,
        status: statusOf(event),
        model: usage?.model ?? null,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        cachedInputTokens: usage?.cachedInputTokens ?? null,
        reasoningTokens: usage?.reasoningTokens ?? null,
        latencyMs: usage?.latencyMs ?? null,
        payload: event as unknown as GenerationEventPayload,
      })
      .run();

    if (usage !== undefined) {
      recordPreInstallUsage(
        this.db,
        { streamerId: run.streamerId, runId: run.runId },
        {
          kind: "llm",
          provider: usage.provider,
          model: usage.model,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedInputTokens: usage.cachedInputTokens,
        }
      );
    }
  }

  finish(
    run: LoggedRun,
    end: { outcome: GenerationOutcome; definitionId?: string; overridden?: boolean }
  ): void {
    this.db
      .update(generationRuns)
      .set({
        outcome: end.outcome,
        definitionId: end.definitionId ?? null,
        overridden: end.overridden ?? false,
        finishedAt: new Date().toISOString(),
      })
      .where(eq(generationRuns.id, run.runId))
      .run();
  }

  /** Every event of one run, oldest first — what the job poll renders. */
  events(runId: string): RunEvent[] {
    return this.db
      .select({ payload: generationEvents.payload })
      .from(generationEvents)
      .where(eq(generationEvents.runId, runId))
      .orderBy(generationEvents.seq)
      .all()
      .map((row) => row.payload as unknown as RunEvent);
  }

  /** The visible chat of an instance: the `message` rows of every chat run it started. */
  chat(instanceId: string): ChatTurn[] {
    const rows = this.db
      .select({ payload: generationEvents.payload, at: generationEvents.createdAt })
      .from(generationEvents)
      .innerJoin(generationRuns, eq(generationRuns.id, generationEvents.runId))
      .where(
        and(
          eq(generationEvents.kind, "message"),
          sql`json_extract(${generationRuns.basis}, '$.instanceId') = ${instanceId}`
        )
      )
      .orderBy(generationEvents.createdAt, generationEvents.seq)
      .all();

    return rows.map((row) => {
      const event = row.payload as unknown as Extract<RunEvent, { kind: "message" }>;
      return { role: event.role, text: event.text, at: Date.parse(row.at) };
    });
  }

  /** `max + 1` per run, read from the table so it survives a restart mid-run. */
  private nextSeq(runId: string): number {
    const [row] = this.db
      .select({ max: sql<number>`coalesce(max(${generationEvents.seq}), 0)` })
      .from(generationEvents)
      .where(eq(generationEvents.runId, runId))
      .all();
    return (row?.max ?? 0) + 1;
  }
}

function statusOf(event: RunEvent): string {
  if (event.kind === "stage" || event.kind === "turn") return event.status;
  if (event.kind === "error") return "failed";
  if (event.kind === "tool" && event.phase === "result" && !event.ok) return "failed";
  return "ok";
}

/* --------------------------------------------------------------------------------------- */
/* The old log, kept only while `generation.ts` and `generationRun.ts` are still here         */
/* --------------------------------------------------------------------------------------- */

export interface GenerationLogRun {
  runId: string;
  streamerId: string;
  description: string;
  origin: GenerationOrigin;
  /**
   * Step 13: the definition and version this run is a revision of. Lands on
   * `generation_runs.basis`, which was reserved for exactly this. Unset for a fresh build.
   */
  basis?: { definitionId: string; fromVersion: number };
}

export interface GenerationLogEvent {
  kind: GenerationEventKind;
  status: GenerationEventStatus;
  /** Only for `kind: "round"`. */
  round?: number;
  /** Which model role answered, when one did. */
  role?: "generate" | "draft";
  /**
   * Present on an event that made a model call. Promotes the token columns **and** writes the
   * matching `goof_usage_events` row — a gate that spends unrecorded money is the same bug as
   * a round that does.
   */
  usage?: LlmUsage;
  latencyMs?: number;
  /** Retries the call absorbed before answering. Their usage is already folded into `usage`. */
  retries?: number;
  payload?: GenerationEventPayload;
  /** The bundle this event produced — `round` and `compile` only. */
  files?: Record<string, string>;
}

export interface GenerationLogEnd {
  outcome: GenerationOutcome;
  /** Set iff a bundle compiled and was stored. */
  definitionId?: string;
  overridden?: boolean;
}

export interface GenerationLog {
  startRun(run: GenerationLogRun): void;
  event(runId: string, event: GenerationLogEvent): void;
  finishRun(runId: string, end: GenerationLogEnd): void;
}

/**
 * The real writer. `seq` is `max + 1` per run, seeded from the table so it survives the
 * in-memory job map being dropped by a `tsx watch` restart mid-run.
 */
export class DbGenerationLog implements GenerationLog {
  private readonly streamers = new Map<string, string>();
  private readonly seq = new Map<string, number>();
  private readonly finished = new Set<string>();

  constructor(private readonly db: Db) {}

  startRun(run: GenerationLogRun): void {
    this.streamers.set(run.runId, run.streamerId);
    this.db
      .insert(generationRuns)
      .values({
        id: run.runId,
        streamerId: run.streamerId,
        description: run.description,
        origin: run.origin,
        basis: run.basis ?? null,
      })
      .run();
  }

  event(runId: string, event: GenerationLogEvent): void {
    const usage = event.usage;

    this.db
      .insert(generationEvents)
      .values({
        id: randomUUID(),
        runId,
        seq: this.nextSeq(runId),
        kind: event.kind,
        status: event.status,
        round: event.round ?? null,
        model: usage?.model ?? null,
        role: event.role ?? null,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        cachedInputTokens: usage?.cachedInputTokens ?? null,
        reasoningTokens: usage?.reasoningTokens ?? null,
        latencyMs: event.latencyMs ?? usage?.latencyMs ?? null,
        retries: event.retries ?? 0,
        payload: event.payload ?? null,
        files: event.files ?? null,
      })
      .run();

    if (usage !== undefined) {
      recordPreInstallUsage(
        this.db,
        { streamerId: this.streamerFor(runId), runId },
        {
          kind: "llm",
          provider: usage.provider,
          model: usage.model,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedInputTokens: usage.cachedInputTokens,
        }
      );
    }
  }

  finishRun(runId: string, end: GenerationLogEnd): void {
    // Idempotent: `run()` has many terminal branches and a `catch` behind all of them, so a
    // second call after an error mid-teardown must not overwrite the real outcome.
    if (this.finished.has(runId)) return;
    this.finished.add(runId);

    this.db
      .update(generationRuns)
      .set({
        outcome: end.outcome,
        definitionId: end.definitionId ?? null,
        overridden: end.overridden ?? false,
        finishedAt: new Date().toISOString(),
      })
      .where(eq(generationRuns.id, runId))
      .run();

    this.streamers.delete(runId);
    this.seq.delete(runId);
  }

  private nextSeq(runId: string): number {
    let current = this.seq.get(runId);
    if (current === undefined) {
      const [row] = this.db
        .select({ max: sql<number>`coalesce(max(${generationEvents.seq}), 0)` })
        .from(generationEvents)
        .where(eq(generationEvents.runId, runId))
        .all();
      current = row?.max ?? 0;
    }
    const next = current + 1;
    this.seq.set(runId, next);
    return next;
  }

  private streamerFor(runId: string): string {
    const cached = this.streamers.get(runId);
    if (cached !== undefined) return cached;
    const [row] = this.db
      .select({ streamerId: generationRuns.streamerId })
      .from(generationRuns)
      .where(eq(generationRuns.id, runId))
      .all();
    if (row === undefined) {
      throw new Error(`generation log: no run ${runId} — event() before startRun()`);
    }
    this.streamers.set(runId, row.streamerId);
    return row.streamerId;
  }
}

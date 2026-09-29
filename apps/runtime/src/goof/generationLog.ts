import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  generationEvents,
  generationRuns,
  type Db,
} from "@goofs/db";
import type { LlmUsage } from "@goofs/llm";
import type {
  GenerationEventKind,
  GenerationEventPayload,
  GenerationEventStatus,
  GenerationOrigin,
  GenerationOutcome,
} from "@goofs/types";
import { recordPreInstallUsage } from "./usage";

/**
 * The generation event log — the one place a run's history is written.
 *
 * It replaced `goof_generation_attempts`, which recorded only repair rounds. Triage verdicts,
 * drafted scenarios, the streamer's approve/edit, and a description refused before a round was
 * ever spent went nowhere — so a refusal left no trace and nothing accumulated the data that
 * says where triage's line falls. See `docs/Goof Creation Flow.md`, "The request log".
 *
 * **Injected into `GenerationJobs`** like `runTests` and `resolveProvider`, so a test can
 * substitute or inspect it and so the runtime keeps one writer for `generation_runs`,
 * `generation_events`, and the `goof_usage_events` rows that pair with a model call. Folding
 * the usage write in here is what removes the scattered `meter()` / `onAttempt` duplication:
 * an event that carries `usage` bills it, once, against the run.
 */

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
        /**
         * From the usage row rather than from `event.latencyMs`.
         *
         * The provider stamps it on every call, so the nine call sites that log a usage row
         * get it without asking — and the column stops being a field that exists, is typed,
         * is written to the database, and is null on every row because nobody passed it.
         *
         * `event.latencyMs` still wins where a caller times something *other* than a model
         * call, which is the only reason both exist.
         */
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

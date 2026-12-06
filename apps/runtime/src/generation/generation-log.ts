import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  generationEvents,
  generationRuns,
  type Db,
} from "@goofs/db";
import type { ChatTurn, RunEvent, RunOutcome } from "@goofs/types";
import { recordPreInstallUsage } from "../goof/usage";

/* --------------------------------------------------------------------------------------- */
/* The run log                                                                                */
/* --------------------------------------------------------------------------------------- */

/**
 * A run's history, in the two tables that already hold it.
 *
 * One row per `RunEvent` in `generation_events`, and one `goof_usage_events` row per event that
 * carries usage — a gate that spends unrecorded money is the same bug as a round that does. The
 * whole event is the row's `payload`, so `GET /goofs/jobs/:id` hands the web back the list it was
 * given.
 *
 * The envelope columns a query reads are `kind`, `seq` and `createdAt`: what happened, in what
 * order, and when. `status` is written too, because the column is `NOT NULL` with no default —
 * it is a value the insert has to supply, not a signal anything reads. What a call cost is not
 * duplicated onto the event row either: it lives in `goof_usage_events`, the table that is
 * read, and in the event's own payload.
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
        basis: run.basis ?? null,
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
        payload: event,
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
    end: { outcome: RunOutcome; definitionId?: string; overridden?: boolean }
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
      .map((row) => row.payload as RunEvent);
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
      const event = row.payload as Extract<RunEvent, { kind: "message" }>;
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
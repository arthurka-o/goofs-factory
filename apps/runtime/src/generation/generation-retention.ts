import { and, eq, isNotNull, isNull, lt, inArray } from "drizzle-orm";
import { generationEvents, generationRuns, type Db } from "@goofs/db";
import type { RunEvent } from "@goofs/types";

export interface PruneOptions {
  /** Runs whose `finishedAt` is older than this are redacted. `0` disables. */
  olderThanDays: number;
  /** Overridable for tests; defaults to now. */
  now?: Date;
}

export interface PruneResult {
  redactedRuns: number;
}

export function pruneGenerationHistory(db: Db, options: PruneOptions): PruneResult {
  // A `GENERATION_RETENTION_DAYS` that is not a number disables retention rather than crashing
  // the boot that calls this: `NaN <= 0` is false, and a cutoff built from it throws.
  if (!Number.isFinite(options.olderThanDays) || options.olderThanDays <= 0) return { redactedRuns: 0 };

  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - options.olderThanDays * 24 * 60 * 60 * 1000).toISOString();

  // Runs with a null `finishedAt` are never pruned: they are either still in flight or were lost to a restart.
  const stale = db
    .select({ id: generationRuns.id })
    .from(generationRuns)
    .where(
      and(
        isNotNull(generationRuns.finishedAt),
        lt(generationRuns.finishedAt, cutoff),
        isNull(generationRuns.redactedAt)
      )
    )
    .all();

  if (stale.length === 0) return { redactedRuns: 0 };
  const ids = stale.map((row) => row.id);
  const redactedAt = now.toISOString();

  db.transaction((tx) => {
    for (const batch of chunk(ids, 200)) {
      tx.update(generationRuns)
        .set({ description: "", redactedAt })
        .where(inArray(generationRuns.id, batch))
        .run();

      const events = tx
        .select({ id: generationEvents.id, payload: generationEvents.payload })
        .from(generationEvents)
        .where(inArray(generationEvents.runId, batch))
        .all();

      for (const event of events) {
        tx.update(generationEvents)
          .set({ payload: redactEvent(event.payload) })
          .where(eq(generationEvents.id, event.id))
          .run();
      }
    }
  });

  return { redactedRuns: ids.length };
}

export function deleteGenerationRun(db: Db, runId: string): { deleted: boolean } {
  const res = db.delete(generationRuns).where(eq(generationRuns.id, runId)).run();
  return { deleted: res.changes > 0 };
}

export function deleteGenerationHistoryForStreamer(
  db: Db,
  streamerId: string
): { deletedRuns: number } {
  const res = db
    .delete(generationRuns)
    .where(eq(generationRuns.streamerId, streamerId))
    .run();
  return { deletedRuns: res.changes };
}

function redactEvent(event: RunEvent | null): RunEvent | null {
  if (event === null) return null;

  switch (event.kind) {
    case "stage":
      return { ...event, note: undefined };
    case "turn":
      return event;
    case "tool":
      return event.phase === "call"
        ? { ...event, args: undefined }
        : { ...event, result: undefined, error: undefined };
    case "message":
      return { ...event, text: "" };
    case "problems":
      // A problem's message quotes the streamer's sentences and the model's code; which file,
      // which line and how many are the envelope.
      return { ...event, problems: event.problems.map((problem) => ({ ...problem, message: "" })) };
    case "retry":
      return { ...event, reason: "" };
    case "error":
      return { ...event, message: "", text: undefined };
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

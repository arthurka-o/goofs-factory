import { and, eq, isNotNull, isNull, lt, inArray } from "drizzle-orm";
import { generationEvents, generationRuns, type Db } from "@goofs/db";
import type { RunEvent } from "@goofs/types";

/**
 * What the generation event log keeps, and for how long.
 *
 * The log is three things at once (see `generationLog.ts`), and they age differently. The
 * **envelope** — a run's verdict, its outcome, what each call cost — is the request log, and
 * refusal rate is a question about the whole of history rather than the last quarter, so it is
 * kept without limit. The **streamer's words** — the description they typed, the sentences they
 * approved, and everything the model wrote that quotes either — are kept only because reading a
 * heavily-rewritten draft next to the description it came from is how "bad draft or bad
 * description" gets answered, and that stops being worth holding indefinitely once nobody is
 * looking at that particular run.
 *
 * So a finished run older than the window is **redacted, not deleted**: the text is stripped out
 * of the run row and out of every event, and everything that is a count, an id, a flag or a
 * timestamp stays. `redactedAt` on the run marks it done and makes the pass idempotent.
 *
 * `deleteGenerationRun` / `deleteGenerationHistoryForStreamer` are the on-demand path — a full
 * delete, events cascading via the foreign key. Nothing calls the per-streamer one yet; it is
 * here so the account-deletion flow, when there is one, has a single function to call rather
 * than a raw query to get right.
 */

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

  // Finished, past the window, not already redacted. An unfinished run is either still going
  // or was lost to a `tsx watch` restart mid-run — either way `finishedAt` is null and it is
  // left alone.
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
          .set({ payload: redactEvent(event.payload), files: null })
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

/**
 * Strip the words out of one event, keeping its shape and every field that is a count, an
 * index, a flag, an id or a timestamp.
 *
 * "The streamer's words" is wider than what they typed. A tool's arguments are the model's
 * edits and the sentences they quote; a problem message quotes both; an unusable answer is
 * the model's raw text. So those go whole, and what stays is the envelope — which stage, which
 * turn, which tool, how long, what it cost — that a question about all of history is answered
 * from.
 */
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

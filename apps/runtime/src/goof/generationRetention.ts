import { and, eq, isNotNull, isNull, lt, inArray } from "drizzle-orm";
import { generationEvents, generationRuns, type Db } from "@goofs/db";
import type { GenerationEventKind, GenerationEventPayload } from "@goofs/types";

/**
 * What the generation event log keeps, and for how long.
 *
 * The log is three things at once (see `generationLog.ts`), and they age differently. The
 * **envelope** — a run's verdict, its outcome, how many rounds it took, what each call cost —
 * is the request log, and refusal rate is a question about the whole of history rather than
 * the last quarter, so it is kept without limit. The **streamer's words** — the description
 * they typed and the sentences they approved and edited — are kept only because reading a
 * heavily-rewritten draft next to the description it came from is how "bad draft or bad
 * description" gets answered, and that stops being worth holding indefinitely once nobody is
 * looking at that particular run.
 *
 * So a finished run older than the window is **redacted, not deleted**: the text is stripped
 * out of the run row and every event payload, `files` blobs go, and everything that is a
 * count, an id, a flag, a timestamp or a capability name stays. `redactedAt` on the run marks
 * it done and makes the pass idempotent.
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
  if (options.olderThanDays <= 0) return { redactedRuns: 0 };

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
        .select({
          id: generationEvents.id,
          kind: generationEvents.kind,
          payload: generationEvents.payload,
        })
        .from(generationEvents)
        .where(inArray(generationEvents.runId, batch))
        .all();

      for (const event of events) {
        tx.update(generationEvents)
          .set({
            payload: redactPayload(event.kind as GenerationEventKind, event.payload),
            files: null,
          })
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
 * Strip the streamer's words out of one event payload, keeping the shape and every field that
 * is a count, an index, a flag, an id or a capability name.
 *
 * A scenario's `text` becomes `""` rather than being removed, so `outward` / `edited` and the
 * length of the list survive — the diff counts on the reader still read after a redaction, the
 * sentences behind them do not.
 */
function redactPayload(
  kind: GenerationEventKind,
  payload: GenerationEventPayload | null
): GenerationEventPayload | null {
  if (payload === null) return null;
  const p = payload as Record<string, unknown>;

  switch (kind) {
    case "triage":
      // `verdict`, `missing`, `dropped`, `waved` are the request-log signal — a capability
      // name and an outcome, not personal text. `reason` and `buildable` are prose about what
      // this streamer asked for.
      return {
        ...p,
        reason: "",
        ...(p.buildable !== undefined ? { buildable: "" } : {}),
      } as GenerationEventPayload;

    case "draft":
      return { scenarios: redactScenarios(p.scenarios) } as GenerationEventPayload;

    case "decision":
      return {
        ...p,
        ...(p.scenarios !== undefined
          ? { scenarios: redactScenarios(p.scenarios) }
          : {}),
      } as GenerationEventPayload;

    case "triage-review":
      return {
        ...p,
        ...(Array.isArray(p.scenarioProblems)
          ? {
              scenarioProblems: (p.scenarioProblems as Record<string, unknown>[]).map(
                (problem) => ({
                  index: problem.index,
                  reason: "",
                  ...(problem.missing !== undefined ? { missing: problem.missing } : {}),
                })
              ),
            }
          : {}),
        ...(p.refusal !== undefined ? { refusal: "" } : {}),
      } as GenerationEventPayload;

    case "write-tests":
      return {
        missing: redactScenarios(p.missing),
        testFile: "",
      } as GenerationEventPayload;

    case "round":
      // `problems` quotes the streamer's sentences and the model's code; `status` already
      // carries whether the round passed.
      return { problems: [] } as GenerationEventPayload;

    case "compile":
      return {
        ...p,
        ...(p.problems !== undefined ? { problems: [] } : {}),
      } as GenerationEventPayload;

    case "install":
      return payload;

    default:
      // An unknown kind is a pipeline step added since this was written. Drop the payload
      // whole rather than leak text a new shape might carry.
      return null;
  }
}

function redactScenarios(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.map((scenario) => {
    const s = scenario as Record<string, unknown>;
    return {
      text: "",
      outward: s.outward === true,
      ...(s.edited !== undefined ? { edited: s.edited === true } : {}),
    };
  });
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

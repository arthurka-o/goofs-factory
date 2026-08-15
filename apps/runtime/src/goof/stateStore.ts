import { eq } from "drizzle-orm";
import { goofStateSnapshots, type Db } from "@goofs/db";
import type { ControlDescriptor, Viewer } from "@goofs/goof-sdk";

export interface PersistedGoofState {
  version: number;
  data: unknown;
  controls: ControlDescriptor[];
  pool: Record<string, Viewer[]>;
  updatedAt: string;
}

/** At most one disk write per instance per this interval, plus a flush on shutdown. */
const COALESCE_MS = 250;

/**
 * Durable goof state.
 *
 * Two different restarts both have to preserve state, and this handles the harder one: the
 * runtime process dying mid-stream (deploy, crash, VPS reboot). A streamer should not lose a
 * half-marked board because we deployed. Memory is the working copy and writes go through on
 * publish, coalesced — a chatty goof publishing per chat message must not turn into a disk
 * write per chat message.
 */
export class StateStore {
  private pending: Partial<PersistedGoofState> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(
    private readonly db: Db,
    private readonly instanceId: string,
    private readonly coalesceMs: number = COALESCE_MS
  ) {}

  load(): PersistedGoofState | null {
    const [row] = this.db
      .select()
      .from(goofStateSnapshots)
      .where(eq(goofStateSnapshots.goofInstanceId, this.instanceId))
      .limit(1)
      .all();

    if (!row) return null;
    return {
      version: row.version,
      data: row.data,
      controls: row.controls ?? [],
      pool: row.pool ?? {},
      updatedAt: row.updatedAt,
    };
  }

  /** Records a change and schedules a write. Returns immediately. */
  update(patch: Partial<PersistedGoofState>): void {
    if (this.disposed) return;
    this.pending = { ...this.pending, ...patch };
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.writeNow();
    }, this.coalesceMs);
    // Never hold the process open for a state write; the shutdown flush covers correctness.
    this.timer.unref?.();
  }

  /** Forces any pending write to disk. Called on stop and on process shutdown. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.writeNow();
  }

  /** Used by the platform's "reset goof state" control. */
  clear(): void {
    this.pending = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.db
      .delete(goofStateSnapshots)
      .where(eq(goofStateSnapshots.goofInstanceId, this.instanceId))
      .run();
  }

  dispose(): void {
    this.flush();
    this.disposed = true;
  }

  private writeNow(): void {
    const patch = this.pending;
    if (!patch) return;
    this.pending = null;

    const current = this.load();
    const next: PersistedGoofState = {
      version: patch.version ?? current?.version ?? 0,
      data: "data" in patch ? patch.data : current?.data,
      controls: patch.controls ?? current?.controls ?? [],
      pool: patch.pool ?? current?.pool ?? {},
      updatedAt: new Date().toISOString(),
    };

    this.db
      .insert(goofStateSnapshots)
      .values({
        goofInstanceId: this.instanceId,
        version: next.version,
        updatedAt: next.updatedAt,
        data: next.data,
        controls: next.controls,
        pool: next.pool,
      })
      .onConflictDoUpdate({
        target: goofStateSnapshots.goofInstanceId,
        set: {
          version: next.version,
          updatedAt: next.updatedAt,
          data: next.data,
          controls: next.controls,
          pool: next.pool,
        },
      })
      .run();
  }
}

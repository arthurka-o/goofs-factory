import { eq } from "drizzle-orm";
import { goofInstances, goofStateSnapshots, type Db } from "@goofs/db";
import type { ControlDescriptor, ControlValue, Viewer } from "@goofs/goof-sdk";
import type { VoiceBinding } from "@goofs/types";

export interface PersistedGoofState {
  version: number;
  data: unknown;
  controls: ControlDescriptor[];
  pool: Record<string, Viewer[]>;
}

/**
 * Everything durable about a running instance, in one patch shape regardless of which table
 * it lands in. Callers say *what changed*; where it goes and how urgently is decided here.
 */
export interface DurablePatch {
  version?: number;
  data?: unknown;
  controls?: ControlDescriptor[];
  pool?: Record<string, Viewer[]>;
  controlValues?: Record<string, ControlValue>;
  voiceBindings?: Record<string, VoiceBinding>;
  running?: boolean;
}

/** At most one coalesced disk write per instance per this interval, plus a flush on shutdown. */
const COALESCE_MS = 250;

type Target = "snapshot" | "instance";

interface FieldSpec {
  target: Target;
  /**
   * Instance fields are read by the web app in another process, so they write through immediately; coalescing them risks stale reads.
   * Snapshot fields change at goof frequency and stay coalesced.
   */
  immediate?: boolean;
}

const FIELDS: Record<keyof DurablePatch, FieldSpec> = {
  version: { target: "snapshot" },
  data: { target: "snapshot" },
  controls: { target: "snapshot" },
  pool: { target: "snapshot" },
  controlValues: { target: "instance", immediate: true },
  voiceBindings: { target: "instance", immediate: true },
  // Lifecycle, and correctness-relevant on the way down: boot resumes whatever `running` says,
  // so a stop that never reached disk comes back up running.
  running: { target: "instance", immediate: true },
};

type SnapshotPatch = Pick<DurablePatch, "version" | "data" | "controls" | "pool">;
type InstancePatch = Pick<DurablePatch, "controlValues" | "voiceBindings" | "running">;

/**
 * New durable state goes through this class: add a key to DurablePatch and a row to FIELDS.
 * Do not hand-roll db.update(goofInstances) alongside it.
 */
export class InstancePersistence {
  private pendingSnapshot: SnapshotPatch | null = null;
  private pendingInstance: InstancePatch | null = null;
  private timer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(
    private readonly db: Db,
    private readonly instanceId: string,
    private readonly coalesceMs: number = COALESCE_MS
  ) {}

  loadSnapshot(): PersistedGoofState | null {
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
    };
  }

  /** Records a change and routes it. Returns immediately; coalesced fields land later. */
  update(patch: DurablePatch): void {
    if (this.disposed) return;

    let immediate: InstancePatch | null = null;

    for (const key of Object.keys(patch) as (keyof DurablePatch)[]) {
      const spec = FIELDS[key];
      // An unknown key means someone extended DurablePatch without declaring where it goes.
      // Losing it silently is exactly the class of bug this table exists to prevent.
      if (!spec) throw new Error(`No persistence target declared for "${String(key)}"`);

      const value = patch[key];
      if (spec.immediate) {
        (immediate ??= {})[key as keyof InstancePatch] = value as never;
      } else if (spec.target === "snapshot") {
        (this.pendingSnapshot ??= {})[key as keyof SnapshotPatch] = value as never;
      } else {
        (this.pendingInstance ??= {})[key as keyof InstancePatch] = value as never;
      }
    }

    if (immediate) this.writeInstance(immediate);
    if (this.pendingSnapshot || this.pendingInstance) this.schedule();
  }

  /** Forces any pending write to disk. Called on stop and on process shutdown. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.writeNow();
  }

  /** Used by the platform's "reset goof state" control. Instance config is not state. */
  clearSnapshot(): void {
    this.pendingSnapshot = null;
    this.db
      .delete(goofStateSnapshots)
      .where(eq(goofStateSnapshots.goofInstanceId, this.instanceId))
      .run();
  }

  dispose(): void {
    this.flush();
    this.disposed = true;
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.writeNow();
    }, this.coalesceMs);
    // Never hold the process open for a state write; the shutdown flush covers correctness.
    this.timer.unref?.();
  }

  private writeNow(): void {
    const snapshot = this.pendingSnapshot;
    const instance = this.pendingInstance;
    this.pendingSnapshot = null;
    this.pendingInstance = null;

    if (snapshot) this.writeSnapshot(snapshot);
    if (instance) this.writeInstance(instance);
  }

  private writeInstance(patch: InstancePatch): void {
    this.db
      .update(goofInstances)
      .set(patch)
      .where(eq(goofInstances.id, this.instanceId))
      .run();
  }

  private writeSnapshot(patch: SnapshotPatch): void {
    const current = this.loadSnapshot();
    const next: PersistedGoofState = {
      version: patch.version ?? current?.version ?? 0,
      data: "data" in patch ? patch.data : current?.data,
      controls: patch.controls ?? current?.controls ?? [],
      pool: patch.pool ?? current?.pool ?? {},
    };

    this.db
      .insert(goofStateSnapshots)
      .values({
        goofInstanceId: this.instanceId,
        version: next.version,
        data: next.data,
        controls: next.controls,
        pool: next.pool,
      })
      .onConflictDoUpdate({
        target: goofStateSnapshots.goofInstanceId,
        set: {
          version: next.version,
          data: next.data,
          controls: next.controls,
          pool: next.pool,
        },
      })
      .run();
  }
}

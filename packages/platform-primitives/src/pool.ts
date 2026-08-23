import type { ChatSource, Pool, Unsubscribe, Viewer } from "@goofs/goof-sdk";

export interface PoolRegistryDeps {
  chat: ChatSource;
  /** Pools restored from the state snapshot, keyed by command. */
  restored: Record<string, Viewer[]>;
  onChange: (pools: Record<string, Viewer[]>) => void;
  /**
   * The same source of randomness the goof gets as `goof.random`.
   *
   * Passed in rather than reached for, because `pickRandom` is the one platform primitive
   * whose *result* a goof's test asserts on: "rerolling picks somebody in the pool" is
   * checkable either way, but "rerolling twice in a row picks the same person" needs the
   * platform's own draw to be reproducible too. A pool that ignored the seed would make the
   * seed a half-measure.
   */
  random: () => number;
}

/**
 * Opt-in viewer pools. Viewers join by typing the pool's command; we never use the raw
 * `chatters` API, because being TTS'd and shown on stream is high-visibility enough that
 * consent-by-opt-in is the right default. (`chatters` stays a documented fallback if a pool
 * runs dry.)
 *
 * Pools are the *platform's* to store, not the goof's: losing one mid-stream would mean
 * asking every viewer to re-join, which is precisely the visible failure durable state
 * exists to prevent.
 */
export class PoolRegistry {
  private pools = new Map<string, Map<string, Viewer>>();
  private subscriptions: Unsubscribe[] = [];

  constructor(private readonly deps: PoolRegistryDeps) {}

  create(command: string): Pool {
    const trigger = command.trim().toLowerCase();

    const existing = this.pools.get(trigger);
    const entries = existing ?? new Map<string, Viewer>();

    if (!existing) {
      // Restore before the first message lands, so a mid-stream restart is invisible.
      for (const viewer of this.deps.restored[trigger] ?? []) {
        entries.set(viewer.userId, viewer);
      }
      this.pools.set(trigger, entries);

      this.subscriptions.push(
        this.deps.chat.onMessage((msg) => {
          if (msg.text.trim().toLowerCase() !== trigger) return;
          // Keyed by userId, so a viewer spamming the command is idempotent.
          if (entries.has(msg.userId)) return;
          entries.set(msg.userId, {
            userId: msg.userId,
            userLogin: msg.userLogin,
            displayName: msg.displayName,
          });
          this.deps.onChange(this.snapshot());
        })
      );
    }

    const notify = () => this.deps.onChange(this.snapshot());

    return {
      command: trigger,
      entries: () => [...entries.values()],
      size: () => entries.size,
      has: (userId: string) => entries.has(userId),
      remove: (userId: string) => {
        if (entries.delete(userId)) notify();
      },
      clear: () => {
        if (entries.size === 0) return;
        entries.clear();
        notify();
      },
    };
  }

  /** Null on an empty pool: rerolling before anyone has opted in is normal, not an error. */
  pickRandom(pool: Pool): Viewer | null {
    const entries = pool.entries();
    if (entries.length === 0) return null;
    return entries[Math.floor(this.deps.random() * entries.length)];
  }

  snapshot(): Record<string, Viewer[]> {
    const out: Record<string, Viewer[]> = {};
    for (const [command, entries] of this.pools) {
      out[command] = [...entries.values()];
    }
    return out;
  }

  dispose(): void {
    for (const unsubscribe of this.subscriptions) unsubscribe();
    this.subscriptions = [];
    this.pools.clear();
  }
}

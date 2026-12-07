import { randomUUID } from "node:crypto";

/** One clip dispatched to the overlay. Mirrors {@link Speech}, minus a speaker: a clip plays
 *  on its own control's channel, not a named voice. */
export interface DispatchedClip {
  controlId: string;
  url: string;
  gain?: number;
  loop?: boolean;
  /** Correlates this dispatch with the `audioEnded` the overlay sends back. */
  id: string;
}

export interface ClipDirectorOptions {
  deliver: (clip: DispatchedClip) => void;
  /** The timeout only releases the awaiting caller; it does not stop the clip, so an early resolve can start speech over a still-playing clip. */
  awaitTimeoutMs?: number;
}

const DEFAULT_AWAIT_TIMEOUT_MS = 30_000;

export class ClipDirector {
  private readonly deliver: ClipDirectorOptions["deliver"];
  private readonly awaitTimeoutMs: number;
  /** Present only for `{ await: true }` callers — the common path allocates nothing here. */
  private awaiting = new Map<string, () => void>();
  private timers = new Set<NodeJS.Timeout>();
  private disposed = false;

  constructor(options: ClipDirectorOptions) {
    this.deliver = options.deliver;
    this.awaitTimeoutMs = options.awaitTimeoutMs ?? DEFAULT_AWAIT_TIMEOUT_MS;
  }

  /**
   * Dispatches immediately — there is nothing to queue or drop — and resolves on dispatch
   * unless `opts.await` asks to wait for the overlay's end report instead.
   */
  play(
    clip: Omit<DispatchedClip, "id">,
    opts?: { await?: boolean }
  ): Promise<void> {
    if (this.disposed) return Promise.resolve();

    const id = randomUUID();
    let settle: (() => void) | undefined;
    const done = opts?.await
      ? new Promise<void>((resolve) => {
          settle = resolve;
        })
      : undefined;

    this.deliver({ ...clip, id });
    if (settle) this.arm(id, settle);
    return done ?? Promise.resolve();
  }

  /** Unknown clip ids are ignored, not logged: they can arrive after a timeout fired, after a restart, or from a second Browser Source. */
  audioEnded(clipId: string): void {
    this.awaiting.get(clipId)?.();
  }

  private arm(id: string, settle: () => void): void {
    // Do not `.unref()` this timer: it alone tracks an outstanding await, so an idle process could exit before it fires, abandoning the waiting caller.
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.awaiting.delete(id);
      settle();
    }, this.awaitTimeoutMs);
    this.timers.add(timer);

    this.awaiting.set(id, () => {
      clearTimeout(timer);
      this.timers.delete(timer);
      this.awaiting.delete(id);
      settle();
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();

    // Same reasoning as `SpeechDirector.dispose`: a goof torn down mid-`await` must not be
    // left hanging forever just because the instance is going away.
    for (const release of this.awaiting.values()) release();
    this.awaiting.clear();
  }
}

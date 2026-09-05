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
  /**
   * How long an awaiting caller waits for an end signal that never comes — a closed overlay,
   * OBS not running, a reloaded page. Backstop only, and a single flat number rather than
   * `SpeechDirector`'s estimate-plus-grace: a clip carries no character count to estimate a
   * duration from, and there is no channel budget here to protect either, so there is nothing
   * for a tighter number to buy. Generous on purpose — resolving early would let a goof start
   * talking over a fanfare that is, in fact, still playing.
   */
  awaitTimeoutMs?: number;
}

const DEFAULT_AWAIT_TIMEOUT_MS = 30_000;

/**
 * Owns `goof.audio.play`'s completion signal end to end, the same job `SpeechDirector` does
 * for `tts.speak`. Deliberately thinner: TTS budgets a fixed number of concurrent channels and
 * drops the newest-first backlog because chat volume outruns speech throughput, and none of
 * that applies to a goof deciding, on its own initiative, to fire a fanfare — there is no
 * incoming burst to shed. So this is just id issuance and an await-or-timeout, not a queue.
 */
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

  /**
   * The overlay reporting that a clip stopped — played out, stopped via `goof.audio.stop`, or
   * superseded by a newer clip on the same control; the overlay's own channel teardown fires
   * `onEnded` on all three paths alike, so nothing here has to tell them apart.
   *
   * Unknown ids are ignored rather than logged, same as `SpeechDirector.speechEnded`: a panel
   * press dispatches with an id nothing is waiting on, and either kind can arrive after its
   * timeout already fired, after a restart, or from a second Browser Source on the same
   * instance.
   */
  audioEnded(clipId: string): void {
    this.awaiting.get(clipId)?.();
  }

  private arm(id: string, settle: () => void): void {
    // Deliberately not `.unref()`'d, unlike `SpeechDirector.armAwait`'s: that one is a fallback
    // layered on top of a *separate* channel-hold timer that is already ref'd and keeps the
    // process alive regardless, so unreffing it costs nothing. Here this timer is the only
    // thing tracking an outstanding await — unreffing it would let an idle process exit before
    // it ever fires, silently abandoning the waiting caller rather than releasing it.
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

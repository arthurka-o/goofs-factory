/** Only `setTimeout`, `setInterval`, `clearTimeout` and `clearInterval` are shimmed; `Date` and `queueMicrotask` stay real, so read time via `goof.now()`. */
export type TimerCallback = (...args: unknown[]) => void;

interface ScheduledTimer {
  id: number;
  /** Logical ms at which this next fires. */
  at: number;
  /** `every` may be `0`, so use `repeat` rather than a zero period to tell a one-shot from an interval. */
  every: number;
  repeat: boolean;
  callback: TimerCallback;
  args: unknown[];
  /** Two timers due at the same instant fire in the order they were set, not in map order. */
  seq: number;
}

export interface TestTimersOptions {
  /**
   * Reads the harness's logical clock. A timer is keyed to the same time `goof.now()` reports,
   * so a goof that waits for `5_000` from now and a test that advances `5_000` agree.
   */
  now: () => number;
  /**
   * Caps callbacks fired by one `advance` so a long jump across a short interval cannot hang a round.
   * Hitting the cap is not an error; the round still sees what was published.
   */
  maxFiresPerAdvance?: number;
}

export class TestTimers {
  private readonly now: () => number;
  private readonly maxFires: number;
  private readonly real: {
    setTimeout: typeof globalThis.setTimeout;
    setInterval: typeof globalThis.setInterval;
    clearTimeout: typeof globalThis.clearTimeout;
    clearInterval: typeof globalThis.clearInterval;
  };
  private readonly timers = new Map<number, ScheduledTimer>();
  private nextId = 1;
  private nextSeq = 0;
  private installed = false;

  constructor(options: TestTimersOptions) {
    this.now = options.now;
    this.maxFires = options.maxFiresPerAdvance ?? 5_000;
    this.real = {
      setTimeout: globalThis.setTimeout,
      setInterval: globalThis.setInterval,
      clearTimeout: globalThis.clearTimeout,
      clearInterval: globalThis.clearInterval,
    };
  }

  /**
   * Swap the four globals for the shim. Idempotent, so a case that somehow reaches here twice
   * does not capture the shim as "the real one" and then hand the shim back on restore.
   */
  install(): void {
    if (this.installed) return;
    const g = globalThis as Record<string, unknown>;
    g.setTimeout = this.setTimeout;
    g.setInterval = this.setInterval;
    g.clearTimeout = this.clearTimeout;
    g.clearInterval = this.clearInterval;
    this.installed = true;
  }

  /** Restoring the real globals also discards every pending timer, so none leaks into the next case. */
  restore(): void {
    if (!this.installed) return;
    const g = globalThis as Record<string, unknown>;
    g.setTimeout = this.real.setTimeout;
    g.setInterval = this.real.setInterval;
    g.clearTimeout = this.real.clearTimeout;
    g.clearInterval = this.real.clearInterval;
    this.timers.clear();
    this.installed = false;
  }

  readonly setTimeout = (callback: TimerCallback, ms?: number, ...args: unknown[]): number =>
    this.schedule(callback, ms, args, { repeat: false });

  readonly setInterval = (callback: TimerCallback, ms?: number, ...args: unknown[]): number =>
    this.schedule(callback, ms, args, { repeat: true });

  /** `clearTimeout` and `clearInterval` are the same operation on a handle either global made. */
  readonly clearTimeout = (id?: number): void => this.cancel(id);

  readonly clearInterval = (id?: number): void => this.cancel(id);

  /** A callback that throws propagates out of `fireDue` and fails that case; it must not escape to the worker's `uncaughtException`, which would kill every remaining case. */
  async fireDue(settle: () => Promise<void>): Promise<number> {
    let fired = 0;

    while (fired < this.maxFires) {
      const now = this.now();
      const due = [...this.timers.values()]
        .filter((timer) => timer.at <= now)
        .sort((a, b) => a.at - b.at || a.seq - b.seq);
      if (due.length === 0) return fired;

      for (const timer of due) {
        if (fired >= this.maxFires) return fired;
        // A callback earlier in this same batch may have cancelled this one.
        if (!this.timers.has(timer.id)) continue;

        // An interval is rescheduled from its previous deadline, not from now, so a 10s advance over a 1s interval fires it ten times.
        if (timer.repeat) {
          timer.at += timer.every;
        } else {
          this.timers.delete(timer.id);
        }

        fired++;
        timer.callback(...timer.args);
      }

      await settle();
    }

    return fired;
  }

  private schedule(
    callback: TimerCallback,
    ms: number | undefined,
    args: unknown[],
    kind: { repeat: boolean }
  ): number {
    // A negative or NaN delay is a zero delay on a real event loop. A goof computing
    // `someInstant - goof.now()` when `someInstant` has already passed gets the same.
    const delay = delayOf(ms);
    const id = this.nextId++;
    this.timers.set(id, {
      id,
      at: this.now() + delay,
      every: delay,
      repeat: kind.repeat,
      callback,
      args,
      seq: this.nextSeq++,
    });
    return id;
  }

  private cancel(id: number | undefined): void {
    if (id === undefined) return;
    this.timers.delete(id);
  }
}

/** `undefined`, a negative, and a `NaN` all mean "as soon as possible". */
function delayOf(ms: number | undefined): number {
  if (ms === undefined || Number.isNaN(ms) || ms < 0) return 0;
  return ms;
}

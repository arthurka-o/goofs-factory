/**
 * A fake `setTimeout` / `setInterval` for the test harness, driven by `test.advance()`.
 *
 * **Why this exists.** A goof's behaviour is allowed to be a real timer — *"the card stays on
 * screen for five seconds before fading out"* is a sentence a streamer approves, and nothing
 * about it is unreasonable. The harness simply could not check it: `advance` moved `goof.now()`
 * and nothing else, so a `setTimeout` the goof set never fired. A case asserting on one was
 * unwinnable from round one, and the repair loop's response was to keep buying rounds to fix a
 * goof that was already right.
 *
 * **What it is.** The four timer globals are swapped for the shim for the duration of one case,
 * and swapped back after it. Timers are keyed to the same logical clock `goof.now()` reads, so
 * `advance(5000)` fires everything due within five logical seconds — in deadline order, settling
 * the harness's pending work between batches, which is the order a real event loop would have
 * run them in. It costs no real time, which is the property that makes such a case both
 * readable and reproducible.
 *
 * **What it is not.** Not a fake-timers library, and the line is drawn at what a goof can
 * actually reach:
 *
 * - `setImmediate` and `queueMicrotask` are left alone. Both already resolve in real time, and
 *   the harness's own {@link ../testing.settle} drains on `setImmediate`.
 * - `Date` is left alone. The harness dates chat messages with it, and a goof is expected to
 *   read time through `goof.now()`. A delay the goof derives from `Date.now()` still works —
 *   whatever number reaches `setTimeout` is relative, and that is all this cares about.
 * - A timer a case never advances to does not fire. Time moves when a test says it does, and
 *   nowhere else.
 *
 * **One consequence worth knowing about.** A goof whose `start` blocks on a timer — `await new
 * Promise(r => setTimeout(r, 1000))` before returning — now never returns from `start`, where
 * before it waited out the second in real time and carried on. That is the right way round: such
 * a goof cannot be driven from outside at all, and the worker timeout names the case that hung
 * instead of the case quietly passing on a wall-clock accident.
 */

/** Node's `setTimeout` also accepts extra arguments, which it hands to the callback. */
export type TimerCallback = (...args: unknown[]) => void;

interface ScheduledTimer {
  id: number;
  /** Logical ms at which this next fires. */
  at: number;
  /**
   * The repeat period for an interval, `0` for a one-shot.
   *
   * A separate {@link ScheduledTimer.repeat} rather than "a period of zero means one-shot",
   * because `setInterval(fn, 0)` is a real interval that repeats as fast as the loop allows and
   * reading it as a one-shot would quietly stop it after its first tick.
   */
  every: number;
  repeat: boolean;
  callback: TimerCallback;
  args: unknown[];
  /**
   * Insertion order, so two timers due at the same instant fire in the order they were set —
   * the tiebreak a real event loop also applies, and the one a test that sets a chain of
   * zero-delay timeouts quietly depends on.
   */
  seq: number;
}

export interface TestTimersOptions {
  /**
   * Reads the harness's logical clock. A timer is keyed to the same time `goof.now()` reports,
   * so a goof that waits for `5_000` from now and a test that advances `5_000` agree.
   */
  now: () => number;
  /**
   * Ceiling on callbacks fired by one `advance`, so a 24-hour jump across a 1ms interval cannot
   * turn a round into a hang. Reaching it is not a failure — a case asserting on a busy goof
   * should see what it published, not an error about how it got there.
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

  /**
   * Put the real globals back.
   *
   * Anything still scheduled goes with them. The registry belongs to one case, and a leftover
   * interval reaching the next case would be a timer the next test cannot see or cancel.
   */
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

  /**
   * Fire everything due at the current clock, and return how many callbacks ran.
   *
   * `settle` is the harness's own drain, called after each batch rather than once at the end: a
   * callback that publishes state or starts a chain of its own has to land before the next
   * batch decides what is due, or a `setTimeout` scheduling a `setTimeout` would fire the
   * second one against a clock the first one has not been allowed to move yet.
   *
   * A callback that throws propagates out of here and up through the test case, which reports
   * it as that case's failure. That is better than the alternative — an exception escaping into
   * the worker's `uncaughtException` takes every remaining case with it.
   */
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

        // Rescheduled before it runs, so a `clearInterval` from inside its own callback still
        // finds a live handle to cancel — the same order the real event loop uses.
        //
        // From its own previous deadline, not from now. An interval over a 10s advance fires
        // ten times, because ten seconds passed — advancing it by `now` instead would fold all
        // ten into one and silently change the goof's rate for the rest of the case.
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

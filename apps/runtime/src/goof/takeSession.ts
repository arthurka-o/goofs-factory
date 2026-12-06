import type { GenerateObjectOptions, GenerateTextOptions, LlmProvider } from "@goofs/llm";
import { settle } from "@goofs/platform-primitives";
import type {
  ControlDescriptor,
  ControlValue,
  GoofTestCase,
  PlatformId,
  PlayedClip,
  Viewer,
} from "@goofs/goof-sdk";

/**
 * The live instance, as a take reads it.
 *
 * Narrow on purpose: a session needs the instance's data, controls, pool and log ring, plus
 * the instance's real control values to snapshot when the take starts — nothing else. The
 * runtime hands it over as closures, so this module never has to know what a
 * `GoofInstanceRuntime` is, and the two files cannot grow an import cycle between them.
 */
export interface TakeSessionHost {
  /** The instance's current goof state — what a case's `test.state()` reads. */
  liveState(): unknown;
  /** The instance's current control descriptors — what a case's `test.controls()` reads. */
  liveControls(): ControlDescriptor[];
  /** The live registry's pool — what a case's `test.pool()` reads. */
  livePool(): Record<string, Viewer[]>;
  /** The instance's recent log lines — what a case's `test.logs()` reads. */
  liveLogs(): { level: string; message: string }[];
  /** The instance's real control values, as they are right now. */
  liveControlValues(): Record<string, ControlValue>;
}

/**
 * One take session: the mode a generated bundle's `logic.test.ts` case drives a live
 * instance in.
 *
 * The instance keeps the *surface* — `beginTake()`, `endTake()`, `settleTake()` and the rest
 * stay on `GoofInstanceRuntime`, because that is what the panel and `TakePlayer` call — and
 * the work lives here. Nothing in this file knows what any goof does.
 */
export class TakeSession {
  /**
   * Take playback. While `TakePlayer` runs one of this goof's `logic.test.ts` cases against
   * this instance, `now()` and `random()` come from here instead of the wall clock and
   * `Math.random`, so a case's `advance()`/`random()`/`llm()` drive the goof exactly as they
   * do in CI. `takeSpoken` collects lines for the case's `spoken()`. All cleared by
   * {@link TakeSession.end}.
   */
  private clockOffsetMs = 0;
  private pinnedDraws: number[] | null = null;
  private pinnedDrawIndex = 0;
  private pinnedLlm: (string | object)[] | null = null;
  private takeSpoken: { text: string; as: string }[] | null = null;
  private takePlayed: PlayedClip[] | null = null;
  private takeAudioStopped: string[] | null = null;
  /**
   * Work a case's own step kicked off — a control handler's promise, most often, which is how
   * `await goof.tts.speak(...)` inside it gets in here. `null` outside a take: the same hook
   * production always leaves unset (`GoofContextDeps.onPending`'s own doc), because tracking
   * every promise a goof ever starts would grow without bound on an instance that runs
   * forever. A take is not forever — it starts and ends — so this arms the same tracking for
   * exactly its length, and {@link TakeSession.settle} is what a live take's
   * `press`/`say`/`advance` wait on instead of guessing with a fixed pause.
   */
  private takePending: Promise<unknown>[] | null = null;
  /**
   * The instance's real control values, snapshotted the moment a take starts. A take replays
   * its case's own `press()` calls for real, and a case that assigns a valued control (a clip,
   * a label) as its own precondition — the worked example does exactly this for an `audio`
   * control — makes that assignment for real against the live instance. Restored by
   * {@link TakeSession.end}, which hands them back for the instance to put back, so
   * rehearsing a take cannot leave a streamer's real settings overwritten by whatever the
   * case happened to press.
   */
  private takeControlValuesBefore: Record<string, ControlValue> | null = null;

  constructor(
    private readonly host: TakeSessionHost,
    private readonly cases: GoofTestCase<unknown, PlatformId>[]
  ) {}

  /** This goof's `logic.test.ts` cases, in bundle order — the takes the panel can play. */
  takeCases(): GoofTestCase<unknown, PlatformId>[] {
    return this.cases;
  }

  /**
   * What a case's `test.state()` / `controls()` / `pool()` read while a take drives this.
   *
   * The pool comes from the live registry rather than from the instance's persisted pool
   * snapshot, and the difference matters: the snapshot is the *persisted* one, which only
   * gains a command once somebody has joined it, while the registry knows the command the
   * moment `pool.create()` runs. A take needs the earlier one — its whole job is to produce
   * the first join, so waiting for one would deadlock.
   */
  currentState(): unknown {
    return this.host.liveState();
  }
  currentControls(): ControlDescriptor[] {
    return this.host.liveControls();
  }
  currentPool(): Record<string, Viewer[]> {
    return this.host.livePool();
  }
  recentLogs(): { level: string; message: string }[] {
    return this.host.liveLogs();
  }

  /** Arm take mode: start collecting spoken/played lines, clock and draws back to a base. */
  begin(): void {
    this.clockOffsetMs = 0;
    this.pinnedDraws = null;
    this.pinnedDrawIndex = 0;
    this.pinnedLlm = null;
    this.takeSpoken = [];
    this.takePlayed = [];
    this.takeAudioStopped = [];
    this.takePending = [];
    // Taken *after* `resetState()` has already run (the caller's order): that resets the
    // goof's own state but never touches control values, so this is still the streamer's real
    // settings, not whatever `initialState` says.
    this.takeControlValuesBefore = { ...this.host.liveControlValues() };
  }

  /**
   * Disarm it — back to the wall clock, real randomness, real model.
   *
   * Hands back the control values the take started from, for the instance to restore: the
   * values themselves are the instance's, and only the instance knows how to put them back
   * where they belong.
   */
  end(): Record<string, ControlValue> | null {
    this.clockOffsetMs = 0;
    this.pinnedDraws = null;
    this.pinnedLlm = null;
    this.takeSpoken = null;
    this.takePlayed = null;
    this.takeAudioStopped = null;
    this.takePending = null;

    if (!this.takeControlValuesBefore) return null;
    const restored = this.takeControlValuesBefore;
    this.takeControlValuesBefore = null;
    return restored;
  }

  /**
   * Waits for whatever a take's last step actually started — a control handler's promise,
   * chiefly, which is how a real `await goof.tts.speak(...)` inside it gets waited on here
   * instead of guessed at with a fixed pause. Draining is repeated because a settled promise's
   * continuation can register more work (`state.publish` after the `speak` that preceded it).
   *
   * The loop is {@link settle}, the same one CI drains with — one copy, so a take and
   * CI cannot settle differently. It differs from CI in one deliberate way: reaching the cap
   * gives up quietly here, where CI fails the case, because a rehearsal is a person watching
   * a panel and there is nobody to hand a failure to. The two policies are named in
   * `settle` itself.
   *
   * A no-op outside a take.
   */
  async settle(): Promise<void> {
    await settle(() => this.takePending);
  }

  advanceClock(ms: number): void {
    this.clockOffsetMs += ms;
  }
  pinRandom(values: number[]): void {
    this.pinnedDraws = [...values];
    this.pinnedDrawIndex = 0;
  }
  pinLlm(answers: (string | object)[]): void {
    this.pinnedLlm = [...answers];
  }
  spokenLines(): { text: string; as: string }[] {
    return this.takeSpoken ? this.takeSpoken.map((line) => ({ ...line })) : [];
  }
  playedClips(): PlayedClip[] {
    return this.takePlayed ? this.takePlayed.map((clip) => ({ ...clip })) : [];
  }
  audioStops(): string[] {
    return this.takeAudioStopped ? [...this.takeAudioStopped] : [];
  }

  /**
   * The clock the goof sees: the wall clock, moved by the case's own `advance()` calls.
   *
   * Wall clock and real randomness, except while a take is playing — then a case's
   * advance()/random() move them, so the goof reacts to a rehearsal the way it does to
   * the same case in CI. Untouched (offset 0, no pinned draws) the rest of the time.
   */
  now(): number {
    return Date.now() + this.clockOffsetMs;
  }

  /** What `goof.random()` returns: the case's pinned draws while a take is playing. */
  random(): number {
    const pinned = this.pinnedDraws;
    if (pinned && pinned.length > 0) {
      const value = pinned[this.pinnedDrawIndex % pinned.length];
      this.pinnedDrawIndex += 1;
      return value;
    }
    return Math.random();
  }

  /** Collect a spoken line for the case's `spoken()`. */
  collectSpeech(text: string, as: string): void {
    if (this.takeSpoken) this.takeSpoken.push({ text, as });
  }

  /** Collect a played clip for the case's `played()`. */
  collectClip(clip: { controlId: string; gain?: number; loop?: boolean }): void {
    if (!this.takePlayed) return;
    this.takePlayed.push({
      controlId: clip.controlId,
      ...(clip.gain === undefined ? {} : { gain: clip.gain }),
      ...(clip.loop ? { loop: true } : {}),
    });
  }

  /** Collect a stopped clip for the case's `audioStopped()`. */
  collectAudioStop(controlId: string): void {
    if (this.takeAudioStopped) this.takeAudioStopped.push(controlId);
  }

  /**
   * Take in a handler's promise, so the take can wait for it.
   *
   * Unset outside a take (`this.takePending` is `null` then), same as production always
   * leaves it — see the field's own doc. A handler's promise lands here already wrapped
   * and rejection-safe (`guard` in `@goofs/platform-primitives`'s context builder), so
   * pushing it is all {@link TakeSession.settle} needs to be able to wait on it.
   */
  trackPending(work: Promise<unknown>): void {
    if (this.takePending) this.takePending.push(work);
  }

  /** The queue a pinned llm answer is taken from. `null` outside a take. */
  pinnedLlmQueue(): (string | object)[] | null {
    return this.pinnedLlm;
  }
}

/**
 * `base`, except that while `getPinned()` returns a non-empty queue the goof's model calls are
 * answered from it — a string for `generateText`, an object (parsed against the goof's own
 * schema) for `generateObject`. This is how a take's `test.llm([...])` reaches the live goof;
 * outside a take the queue is null and every call goes straight through. Mirrors the test
 * harness's `stubLlm`, but falls back to the real provider rather than the fixture.
 */
export function pinnableLlm(
  base: LlmProvider,
  getPinned: () => (string | object)[] | null
): LlmProvider {
  return {
    name: base.name,
    real: base.real,
    model: base.model,

    async generateText(opts: GenerateTextOptions) {
      const queue = getPinned();
      const next = queue?.[0];
      if (typeof next === "string") {
        queue!.shift();
        return {
          text: next,
          usage: { provider: "take", model: "take", inputTokens: 0, outputTokens: 0 },
        };
      }
      return base.generateText(opts);
    },

    async generateObject<T>(opts: GenerateObjectOptions<T>) {
      const queue = getPinned();
      const next = queue?.[0];
      if (next !== undefined && typeof next !== "string") {
        const parsed = opts.schema.safeParse(next);
        if (!parsed.success) {
          throw new Error(
            `Take pinned an llm answer that does not fit the shape the goof asked for`
          );
        }
        queue!.shift();
        return {
          object: parsed.data,
          usage: { provider: "take", model: "take", inputTokens: 0, outputTokens: 0 },
        };
      }
      return base.generateObject(opts);
    },
  };
}

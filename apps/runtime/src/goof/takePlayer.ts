import type {
  ControlDescriptor,
  ControlValue,
  GoofTest,
  GoofTestCase,
  PlatformId,
  PlayedClip,
  TwitchTestSteps,
  Viewer,
} from "@goofs/goof-sdk";
import { AssertionFailed, deepEqual, show } from "@goofs/platform-primitives";
import type { SimulatedTwitchSource } from "@goofs/twitch";
import type { RuntimeEvent } from "@goofs/types";
import type { SimulatedChatSource } from "../chatSource/simulated";
import { usesBeatPacing } from "./beats";

/**
 * Plays one of a goof's `logic.test.ts` cases against its **live** instance so the streamer
 * can watch it unfold on the real overlay.
 *
 * A take reuses the `GoofTestCase` the pipeline already wrote — same code that runs in CI. The
 * only new thing is `LiveGoofTest` below: an implementation of the `GoofTest` handle whose
 * `say`/`press`/`advance` drive the running instance instead of an in-memory fake, and which
 * paces itself so a human can follow each step.
 *
 * **Two pacing granularities.** A case written with `test.beat("…")` markers (Phase 2 of
 * paces *beat to beat*: the actions between two beats fire back to back and
 * the take pauses only on a beat, which is what keeps a case that loops twenty joins from being
 * twenty pauses. A case with no beats falls back to pacing every action, collapsing a run of
 * identical consecutive ones (a `say()` loop) into a single pause.
 *
 * One take at a time, process-wide. `SimulatedChatSource.inject` fans out to every goof on
 * simulated chat (one rehearsal channel, mirroring one Twitch channel), so two takes at once
 * would cross-feed. In practice a streamer rehearses one goof at a time.
 */

/** Auto mode's floor pause after a step, before checking whether the goof has settled. */
const STEP_BEAT_MS = 900;
/** Extra pause when the step produced a spoken line, roughly the length of one. */
const SPOKEN_BEAT_MS = 2_500;

class TakeAborted extends Error {}

/**
 * Everything a take needs from a running instance — the narrow half of `GoofInstanceRuntime`.
 *
 * `GoofInstanceRuntime` satisfies this structurally, so the panel's live instance is still
 * what plays a take; this only says out loud which parts of it a take touches. It is a type
 * declaration and nothing more: the members themselves stay on the instance, because the
 * take is a mode the instance is put into, not a thing it owns.
 */
export interface TakeRuntime {
  readonly instanceId: string;
  /** This goof's `logic.test.ts` cases, in bundle order — the takes the panel can play. */
  takeCases(): GoofTestCase<unknown, PlatformId>[];
  /** Back to `initialState` before the case runs, the way the panel's Reset control does it. */
  resetState(): Promise<void>;
  /** Arm take mode: the clock, the draws and the collected lines. */
  beginTake(): void;
  /** Disarm it — back to the wall clock, real randomness, real model. */
  endTake(): void;
  /** Wait for whatever the last step started. */
  settleTake(): Promise<void>;
  currentState(): unknown;
  currentControls(): ControlDescriptor[];
  currentPool(): Record<string, Viewer[]>;
  takeSpokenLines(): { text: string; as: string }[];
  takePlayedClips(): PlayedClip[];
  takeAudioStops(): string[];
  recentLogs(): { level: string; message: string }[];
  dispatchControl(controlId: string, value: ControlValue): boolean;
  /** Move the clock the case's `advance()` moved. */
  advanceClock(ms: number): void;
  /** Fix what `goof.random()` returns. */
  pinRandom(values: number[]): void;
  /** Fix what `goof.llm` answers. */
  pinLlm(answers: (string | object)[]): void;
}

/** Overridable in tests, so a suite can exercise the real pacing path without the wait. */
export interface TakePlayerOptions {
  stepBeatMs?: number;
  spokenBeatMs?: number;
}

export interface PlayTakeOptions {
  mode: "auto" | "step";
  emit: (event: RuntimeEvent) => void;
}

export class TakePlayer {
  private active: {
    instanceId: string;
    index: number;
    name: string;
    mode: "auto" | "step";
    aborted: boolean;
    /** Set while a `step`-mode take is paused waiting for the next `takeStep`. */
    resumeStep: (() => void) | null;
  } | null = null;

  private readonly stepBeatMs: number;
  private readonly spokenBeatMs: number;

  constructor(
    private readonly simulated: SimulatedChatSource,
    private readonly simulatedTwitch: SimulatedTwitchSource,
    options: TakePlayerOptions = {}
  ) {
    this.stepBeatMs = options.stepBeatMs ?? STEP_BEAT_MS;
    this.spokenBeatMs = options.spokenBeatMs ?? SPOKEN_BEAT_MS;
  }

  isPlaying(): boolean {
    return this.active !== null;
  }

  /** The take in flight, for the snapshot. Null between takes. */
  playing(): { instanceId: string; index: number; name: string; mode: "auto" | "step" } | null {
    if (!this.active) return null;
    const { instanceId, index, name, mode } = this.active;
    return { instanceId, index, name, mode };
  }

  /**
   * Reset the instance, then run case `index` against it. Resolves when the take ends — played
   * out, assertion-failed, or stopped. Assumes the caller has the instance loaded, running and
   * on simulated chat.
   */
  async play(
    runtime: TakeRuntime,
    index: number,
    options: PlayTakeOptions
  ): Promise<void> {
    if (this.active) await this.stop();

    const testCase = runtime.takeCases()[index] as
      | GoofTestCase<unknown, PlatformId>
      | undefined;
    if (!testCase) throw new Error(`This goof has no take at index ${index}`);

    const instanceId = runtime.instanceId;
    const emit = options.emit;

    // Set before the first await, so the snapshot the POST returns already shows the take as
    // playing rather than waiting on the reset.
    this.active = {
      instanceId,
      index,
      name: testCase.name,
      mode: options.mode,
      aborted: false,
      resumeStep: null,
    };
    let step = -1;

    // A case with `test.beat(...)` markers paces beat to beat; one without paces every action.
    const beatPaced = usesBeatPacing(testCase.run);
    // The last action label paced, so a run of identical consecutive ones collapses to one.
    let lastActionLabel: string | null = null;
    // Spoken-line count at the last pause, so the beat after a line gets time to be heard.
    let spokenAtLastPace = 0;

    // The case is written against `initialState`; a faithful replay has to start there.
    await runtime.resetState();
    runtime.beginTake();

    /** Announce a step, then hold until it is time for the next one. Throws if aborted. */
    const pace = async (label: string, kind: "action" | "beat"): Promise<void> => {
      if (this.active?.aborted) throw new TakeAborted();

      if (kind === "beat") {
        lastActionLabel = null;
      } else if (beatPaced) {
        // Between two beats: fire and move on, the loop stays a loop.
        return;
      } else if (label === lastActionLabel) {
        // A `say()` loop with no beats: one pause for the run, not one per line.
        return;
      } else {
        lastActionLabel = label;
      }

      step += 1;
      emit({ type: "take", goofInstanceId: instanceId, phase: "step", step, label });

      if (this.active?.aborted) throw new TakeAborted();

      if (options.mode === "step") {
        await new Promise<void>((resolve) => {
          if (this.active) this.active.resumeStep = resolve;
        });
      } else {
        // Waits for the step's own work to actually finish — a control handler's `await
        // goof.tts.speak(...)` included — rather than guessing it is done after a fixed pause.
        // See `GoofInstanceRuntime.settleTake`.
        await runtime.settleTake();
        const spokeDuring = runtime.takeSpokenLines().length > spokenAtLastPace;
        await delay(this.stepBeatMs + (spokeDuring ? this.spokenBeatMs : 0));
      }

      spokenAtLastPace = runtime.takeSpokenLines().length;
      if (this.active?.aborted) throw new TakeAborted();
    };

    const reportAssert = (passed: boolean, label: string): void => {
      emit({
        type: "take",
        goofInstanceId: instanceId,
        phase: "assert",
        step: Math.max(step, 0),
        label,
        passed,
      });
    };

    const adapter = new LiveGoofTest(
      runtime,
      this.simulated,
      this.simulatedTwitch,
      pace,
      reportAssert
    );

    try {
      await testCase.run(adapter);
      emit({ type: "take", goofInstanceId: instanceId, phase: "done", step, label: testCase.name });
    } catch (err) {
      if (err instanceof TakeAborted) {
        emit({
          type: "take",
          goofInstanceId: instanceId,
          phase: "done",
          step,
          label: testCase.name,
          stopped: true,
        });
      } else {
        // An assertion failure is already reported as its own `assert` event; anything else is
        // the goof or the case throwing, which is worth surfacing the same way.
        if (!(err instanceof AssertionFailed)) {
          reportAssert(false, err instanceof Error ? err.message : String(err));
        }
        emit({ type: "take", goofInstanceId: instanceId, phase: "done", step, label: testCase.name });
      }
    } finally {
      runtime.endTake();
      this.active = null;
    }
  }

  /** Advance a `step`-mode take by one step. No-op otherwise. */
  next(): void {
    const resume = this.active?.resumeStep;
    if (resume) {
      this.active!.resumeStep = null;
      resume();
    }
  }

  /** Cut the current take short. The `play` promise settles with a `done` (stopped) event. */
  async stop(): Promise<void> {
    if (!this.active) return;
    this.active.aborted = true;
    this.active.resumeStep?.();
    this.active.resumeStep = null;
    // Give the run loop a tick to unwind through its catch.
    await delay(0);
  }
}

/* --------------------------------------------------------------------------------------- */

/**
 * The `GoofTest` handle, backed by a live instance instead of the CI fake context. Every
 * action fires against the real goof, then hands control to `pace` so the streamer sees it
 * land before the next one.
 */
class LiveGoofTest implements GoofTest<unknown>, TwitchTestSteps {
  constructor(
    private readonly runtime: TakeRuntime,
    private readonly simulated: SimulatedChatSource,
    private readonly simulatedTwitch: SimulatedTwitchSource,
    private readonly pace: (label: string, kind: "action" | "beat") => Promise<void>,
    private readonly reportAssert: (passed: boolean, label: string) => void
  ) {}

  state(): unknown {
    return this.runtime.currentState();
  }
  controls() {
    return this.runtime.currentControls();
  }
  pool() {
    return this.runtime.currentPool();
  }
  spoken() {
    return this.runtime.takeSpokenLines();
  }
  played() {
    return this.runtime.takePlayedClips();
  }
  audioStopped(): string[] {
    return this.runtime.takeAudioStops();
  }
  logs() {
    return this.runtime.recentLogs();
  }

  async press(controlId: string, value: ControlValue = null): Promise<boolean> {
    const handled = this.runtime.dispatchControl(controlId, value);
    await this.runtime.settleTake();
    await this.pace(`press ${controlId}`, "action");
    return handled;
  }

  async say(text: string, from = "test_viewer"): Promise<void> {
    this.simulated.inject(from, text);
    await this.runtime.settleTake();
    await this.pace(`${from}: ${text}`, "action");
  }

  async advance(ms: number): Promise<void> {
    this.runtime.advanceClock(ms);
    await this.runtime.settleTake();
    await this.pace(`${Math.round(ms / 1000)}s pass`, "action");
  }

  /* --- Twitch platform steps: drive the shared simulated source, then settle and pace. --- */

  private async twitchStep(drive: () => void, label: string): Promise<void> {
    drive();
    await this.runtime.settleTake();
    await this.pace(label, "action");
  }

  async setViewers(count: number | null): Promise<void> {
    await this.twitchStep(
      () => this.simulatedTwitch.setViewers(count),
      count === null ? "viewer count unavailable" : `${count} viewers watching`
    );
  }
  async raid(opts: { from?: string; viewers: number }): Promise<void> {
    await this.twitchStep(
      () => this.simulatedTwitch.raid(opts),
      `${opts.from ?? "a channel"} raids with ${opts.viewers}`
    );
  }
  async follow(from?: string): Promise<void> {
    await this.twitchStep(() => this.simulatedTwitch.follow(from), `${from ?? "someone"} follows`);
  }
  async sub(opts: { from?: string; tier?: 1 | 2 | 3; gifted?: boolean } = {}): Promise<void> {
    await this.twitchStep(() => this.simulatedTwitch.subscribe(opts), `${opts.from ?? "someone"} subscribes`);
  }
  async resub(
    opts: { from?: string; tier?: 1 | 2 | 3; cumulativeMonths?: number; message?: string } = {}
  ): Promise<void> {
    await this.twitchStep(() => this.simulatedTwitch.resub(opts), `${opts.from ?? "someone"} resubscribes`);
  }
  async gift(opts: { gifter?: string | null; tier?: 1 | 2 | 3; total?: number } = {}): Promise<void> {
    await this.twitchStep(
      () => this.simulatedTwitch.gift(opts),
      `${opts.gifter ?? "someone"} gifts ${opts.total ?? 1} sub(s)`
    );
  }
  async cheer(opts: { user?: string | null; bits: number; message?: string }): Promise<void> {
    await this.twitchStep(
      () => this.simulatedTwitch.cheer(opts),
      `${opts.user ?? "someone"} cheers ${opts.bits} bits`
    );
  }
  async streamOnline(): Promise<void> {
    await this.twitchStep(() => this.simulatedTwitch.streamOnline(), "the stream goes live");
  }
  async streamOffline(): Promise<void> {
    await this.twitchStep(() => this.simulatedTwitch.streamOffline(), "the stream ends");
  }

  async beat(label: string): Promise<void> {
    await this.runtime.settleTake();
    await this.pace(label, "beat");
  }

  random(values: number[]): void {
    this.runtime.pinRandom(values);
  }
  llm(answers: (string | object)[]): void {
    this.runtime.pinLlm(answers);
  }

  /**
   * The assertions, through CI's own engine: `deepEqual`, `show` and `AssertionFailed` all
   * come from `@goofs/platform-primitives`, the same ones a bundle's cases are run with in
   * CI. A take and CI therefore judge the same values the same way and raise the same
   * failure — one copy of the engine, which is the only reason "if a take passes in
   * rehearsal it passes in CI" is a fact rather than a hope.
   *
   * The one string that is not the same on both sides is the label the panel reads: it is
   * the case's own message, while CI's failure text goes on to spell out the actual and the
   * expected values. The failure the two paths raise is identical; only the panel's summary
   * of it is shorter.
   */
  assert(condition: boolean, message: string): void {
    this.reportAssert(condition, message);
    if (!condition) throw new AssertionFailed(message);
  }

  assertEqual(actual: unknown, expected: unknown, message?: string): void {
    const ok = deepEqual(actual, expected);
    this.reportAssert(ok, message ?? "values equal");
    if (!ok) {
      throw new AssertionFailed(
        `${message ?? "not equal"}\n  actual:   ${show(actual)}\n  expected: ${show(expected)}`
      );
    }
  }
}

/* --------------------------------------------------------------------------------------- */

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

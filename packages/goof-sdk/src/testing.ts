import type { ControlDescriptor, ControlValue } from "./controls";
import type { Viewer } from "./viewer";
import type { PlatformId, TwitchTestStepsFor } from "./twitch";

/**
 * A test drives a goof from outside, as the streamer and chat do: press a control, post a message, read published state.
 * It never imports `logic.ts` or calls into the goof directly.
 */
export interface GoofTestCase<TState = unknown, TPlatform extends PlatformId = never> {
  /** What is being asserted, in a sentence. Shown as-is when the test fails. */
  name: string;
  /** `demonstrates` is ignored by `runGoofTests`: it only labels which approved scenario a case demonstrates, and does not affect whether the case passes. */
  demonstrates?: number;
  run(test: GoofTest<TState> & TwitchTestStepsFor<TPlatform>): void | Promise<void>;
}

/** One line the goof asked the platform to speak. */
export interface SpokenLine {
  text: string;
  /** The speaker name from `SpeakOptions.as`, or `"default"` when it named none. */
  as: string;
}

export interface PlayedClip {
  controlId: string;
  gain?: number;
  loop?: boolean;
}

/** Every action is async and settles before it resolves: after `await test.say(...)`, any handler it triggered has finished and its published state is readable. */
export interface GoofTest<TState = unknown> {
  /** The state as last published — what the overlay would render right now. */
  state(): TState;

  /** What the goof currently declares for the panel. Re-declaring at runtime is normal. */
  controls(): ControlDescriptor[];

  /**
   * `value` matches the control's kind: `null` for a button, the new setting for a toggle or select, the cell id for a grid press.
   * Returns whether any handler was listening.
   */
  press(controlId: string, value?: ControlValue): Promise<boolean>;

  /**
   * Messages with the same `from` are one viewer: the same user id and display name every time.
   * Chat is filtered before the goof sees it, so anything posted here is what the goof receives.
   */
  say(text: string, from?: string): Promise<void>;

  /** Every line spoken so far, oldest first. A goof that says nothing returns an empty list. */
  spoken(): SpokenLine[];

  /**
   * A press on an `audio` control is not recorded here; that is the streamer playing.
   * `goof.audio.play` is a no-op until the control has a clip; assign one with `press()` first.
   */
  played(): PlayedClip[];

  /** Control ids the goof called `goof.audio.stop` on, oldest first. */
  audioStopped(): string[];

  /** The opt-in pools, by the command that joins them. */
  pool(): Record<string, Viewer[]>;

  /** Anything the goof wrote through `goof.log`, including warnings the platform raised at it. */
  logs(): { level: string; message: string }[];

  /** `random(values)` pins what `goof.random()` returns, in order, cycling past the end of the list. Pin values whenever the outcome under test depends on the draw. */
  random(values: number[]): void;

  /**
   * `advance` moves `goof.now()` and fires timers due in the window, settling their work before resolving.
   * `Date` and `setImmediate` read real time; use `goof.now()` and `setTimeout` instead.
   */
  advance(ms: number): Promise<void>;

  /** A test never reaches a real model: an unpinned `goof.llm` call gets a canned answer. Pin answers when the goof's behaviour depends on what came back. */
  llm(answers: (string | object)[]): void;

  /* Twitch steps (`setViewers`, `raid`, `sub`, …) exist only for goofs that picked Twitch; the neutral handle has none. */
  beat(label: string): Promise<void>;

  /** Fails the test with `message` when `condition` is false. */
  assert(condition: boolean, message: string): void;

  /** Fails unless `actual` deep-equals `expected`. Reports both when it does. */
  assertEqual(actual: unknown, expected: unknown, message?: string): void;
}

import type { ControlDescriptor, ControlValue } from "./controls";
import type { Viewer } from "./viewer";
import type { PlatformId, TwitchTestStepsFor } from "./twitch";

/**
 * What a bundle's optional `logic.test.ts` is written against.
 *
 * A goof's tests exist because every check that runs before them is static: shape, lint and
 * `tsc` all say a bundle is *well-formed*, and the defects generation actually produces are
 * well-formed. A board that cannot be written on typechecks. The only way to catch a goof that
 * does the wrong thing correctly is to run it and look at what it published.
 *
 * A test drives a goof from **outside**, exactly as the streamer and chat do — press a control,
 * post a message, read the state the overlay would render. It never imports `logic.ts` and never
 * calls into the goof directly; the point is to assert what the platform observes, because that
 * is the whole of what a goof is. Reaching inside would test the implementation the repair loop
 * is free to rewrite.
 */
export interface GoofTestCase<TState = unknown, TPlatform extends PlatformId = never> {
  /** What is being asserted, in a sentence. Shown as-is when the test fails. */
  name: string;
  /**
   * Which approved scenario this case is the watchable demonstration of, 1-based, in the order
   * the streamer approved them.
   *
   * A goof's `logic.test.ts` is also its **takes** — cases replayed against the live instance so
   * the streamer watches each situation on the real overlay (`docs/Rehearsal.md`). This tag is
   * how the panel groups a take under the sentence it illustrates and marks which cases are
   * worth watching versus which are mechanical edge coverage. Set it on the one-case-per-sentence
   * cases; leave it off an extra case that pins down a detail nobody asked to watch.
   *
   * Ignored entirely by `runGoofTests` — it changes nothing about what the case asserts or
   * whether it passes.
   */
  demonstrates?: number;
  run(test: GoofTest<TState> & TwitchTestStepsFor<TPlatform>): void | Promise<void>;
}

/** One line the goof asked the platform to speak. */
export interface SpokenLine {
  text: string;
  /** The speaker name from `SpeakOptions.as`, or `"default"` when it named none. */
  as: string;
}

/**
 * One clip the goof asked the platform to play through `goof.audio.play`.
 *
 * No URL, by the same logic as {@link SpokenLine} carrying `text` and not `audioUrl`: the goof
 * never sees the clip, so a test asserting on it would be asserting a platform internal. What
 * the goof chose — the control and the options — is what a test has business checking.
 */
export interface PlayedClip {
  controlId: string;
  gain?: number;
  loop?: boolean;
}

/**
 * The handle a test case is given. Everything a streamer, a viewer, or time itself can do to a
 * running goof, and nothing else.
 *
 * **Every action is async and settles before it resolves** — after `await test.say(...)`, any
 * handler that message triggered has finished and anything it published is readable. That is
 * why there is no separate "flush" step to forget: a test that awaits its actions cannot race
 * the goof it is driving.
 */
export interface GoofTest<TState = unknown> {
  /** The state as last published — what the overlay would render right now. */
  state(): TState;

  /** What the goof currently declares for the panel. Re-declaring at runtime is normal. */
  controls(): ControlDescriptor[];

  /**
   * The streamer operating a control. `value` matches the control's kind: `null` for a button,
   * the new setting for a toggle or a select, the cell id for a grid press.
   *
   * Returns whether anything was listening, which is itself worth asserting — a control the
   * panel shows and nothing handles is a goof that looks fine and does nothing.
   */
  press(controlId: string, value?: ControlValue): Promise<boolean>;

  /**
   * A viewer posting in chat. Messages from the same `from` are one viewer: the same user id,
   * the same display name, every time.
   *
   * Chat is filtered before a goof sees it, so anything said here is something the goof was
   * always going to receive.
   */
  say(text: string, from?: string): Promise<void>;

  /** Every line spoken so far, oldest first. A goof that says nothing returns an empty list. */
  spoken(): SpokenLine[];

  /**
   * Every clip the goof triggered through `goof.audio.play`, oldest first. Mirrors
   * {@link GoofTest.spoken}. A press on an `audio` control is *not* here — that is the streamer
   * playing it, and it is observable in the runtime, not the goof.
   *
   * **`goof.audio.play` is a no-op until the named control has a clip assigned** — a fresh
   * instance starts with none. Asserting a non-empty `played()` therefore needs a `press(...)`
   * first standing in for the streamer picking one, e.g. `await test.press("fanfare",
   * "/api/assets/fanfare.mp3")`, *before* the action that is supposed to trigger the play. Skip
   * that and the assertion can never pass — not because the goof is wrong, but because nothing
   * ever gave it a clip to play. No round can fix this after the fact: `logic.test.ts` is fixed
   * before a round is asked for, so an assertion written unwinnable stays unwinnable for every
   * round that follows.
   */
  played(): PlayedClip[];

  /** Control ids the goof called `goof.audio.stop` on, oldest first. */
  audioStopped(): string[];

  /** The opt-in pools, by the command that joins them. */
  pool(): Record<string, Viewer[]>;

  /** Anything the goof wrote through `goof.log`, including warnings the platform raised at it. */
  logs(): { level: string; message: string }[];

  /**
   * Fixes what `goof.random()` returns, in order, cycling when the goof draws past the end.
   *
   * This is what makes a shuffle or a pick assertable rather than approximately assertable:
   * with the draws pinned, there is exactly one right answer and the test can name it. Left
   * unset, draws come from a seeded sequence that is the same on every run — reproducible, but
   * you cannot predict it, so pin the values whenever the outcome is the thing under test.
   */
  random(values: number[]): void;

  /**
   * Moves time forward for the goof. The clock starts at a fixed instant rather than at the
   * real time, so a test asserting "the second reroll inside the cooldown does nothing" reads
   * the same on every run and takes no real time to say it.
   *
   * It moves `goof.now()` **and fires the timers that come due in the window** — a
   * `setTimeout` the goof set does run when the test advances past it, and the harness settles
   * the work it did before resolving. That is what makes a goof whose behaviour *is* a delay
   * assertable at all: *"the card is gone five seconds after it appeared"* is a sentence a
   * streamer approved, and a test for it is:
   *
   * ```ts
   * await test.press("show");
   * test.assert(test.state().card !== null, "shown at once");
   * await test.advance(4_999);
   * test.assert(test.state().card !== null, "still up just before the deadline");
   * await test.advance(1);
   * test.assert(test.state().card === null, "gone on the fifth second");
   * ```
   *
   * Timers fire in deadline order and the work they do is settled between them, so a chain of
   * delays behaves the way it would in the stream. Nothing fires on its own: time only moves
   * when a test says so, so a case never waits out five seconds to find out what a goof does.
   *
   * Not faked, because a goof is not expected to reach them: `Date` and `setImmediate` read
   * real time. Read the clock through `goof.now()` and express every delay as a `setTimeout`.
   */
  advance(ms: number): Promise<void>;

  /**
   * What `goof.llm.complete` and `goof.llm.generateObject` answer, in order.
   *
   * A test never reaches a real model — an unpinned call gets a canned answer instead. Pin
   * them when the goof's behaviour depends on what came back, which is the only reason a test
   * would care.
   */
  llm(answers: (string | object)[]): void;

  /*
   * Twitch-specific steps (`setViewers`, `raid`, `sub`, …) are not on this neutral handle: they
   * live in `TwitchTestSteps` and are intersected onto the handle a case receives only when the
   * goof picked Twitch. That keeps a non-Twitch goof's generation surface free of them.
   */

  /**
   * A named pause point, for when this case is replayed as a **take** and a human is watching
   * the overlay (`docs/Rehearsal.md`). `label` says what just became true — *"the pool now has
   * three viewers"*, *"the winner is on screen"*.
   *
   * A **no-op under `runGoofTests`**: it asserts nothing and settles nothing. Its only effect is
   * on a live replay, where it becomes the unit of pacing — the take auto-pauses here, or waits
   * for the streamer's *Next* in step mode. A case with no `beat()` calls paces per action
   * instead (every `say`/`press`/`advance`), which is noisier and wrong for a case that loops.
   *
   * So: place a beat where the overlay reaches a state worth looking at, and let mechanical
   * runs — twenty viewers joining, a clock jumped past a cooldown — happen between two beats
   * rather than a pause each.
   */
  beat(label: string): Promise<void>;

  /** Fails the test with `message` when `condition` is false. */
  assert(condition: boolean, message: string): void;

  /** Fails unless `actual` deep-equals `expected`. Reports both when it does. */
  assertEqual(actual: unknown, expected: unknown, message?: string): void;
}

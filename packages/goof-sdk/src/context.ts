import type { ChatMessage, Unsubscribe } from "./chat";
import type { Pool, Viewer } from "./viewer";
import type { ControlDescriptor, ControlValue } from "./controls";
import type { InferObject, ObjectSpec } from "./schema";
import type { PlatformId, TwitchContext } from "./twitch";

export interface LlmOptions {
  system?: string;
  maxOutputTokens?: number;
  temperature?: number;
}

export interface SpeakOptions {
  /**
   * Names a speaker. The view binds a component to the same name, so each avatar animates
   * to *its own* voice rather than to a global amplitude. Defaults to `"default"`.
   *
   * **Naming a speaker here and binding it in the view are two halves of one thing.** A name
   * nothing binds is inert: the platform publishes amplitude to a channel with no listener, the
   * line plays, and the overlay sits perfectly still through it. Nothing errors, which is what
   * makes it easy to ship — the audio is right and only the screen is wrong.
   *
   * So if this goof has a view at all, something in it should be bound to this name —
   * `SpeakingAvatar` needs no image to do it.
   */
  as?: string;
  /**
   * A **voice alias** — a name the goof invents for a role, like `"narrator"` or
   * `"villain"`, not a voice id belonging to some TTS vendor.
   *
   * The streamer binds aliases to concrete voices on their instance, so the same definition
   * runs with different voices for different streamers, and switching TTS providers rebinds
   * config instead of invalidating every goof that ever named a voice. An alias with no
   * binding falls back to the instance's default voice rather than failing.
   */
  voice?: string;
  /**
   * Resolve when this line has finished *playing*, rather than when it has been dispatched.
   *
   * Exists for one shape the catalog keeps returning to: a cast reading a script, where the
   * next line must start when the last one ends. Without it a goof can only guess at a
   * duration and sleep, and the guess drifts out of sync with the audio — invisible in review,
   * obvious on stream.
   *
   * inferred: four catalog goofs are built on that shape (D&D, Endless Debate, Garfield,
   * Jokebot). The count is from reading the catalog entries; the shape is the argument, and
   * the shape does not depend on the count being four.
   *
   * Off by default, because it is the wrong behaviour for the common case: a goof voicing
   * chat wants each message dispatched and dropped if the channels are full, and awaiting
   * playback in that handler would serialise it into a queue that grows without bound.
   *
   * Resolves when the line is done **one way or another** — played out, superseded by a newer
   * line for the same speaker, dropped, or failed. A walker that awaits must never be left
   * hanging by a closed overlay or an unreachable vendor, so this is a completion signal, not
   * a success signal. It says nothing about whether anyone heard it.
   */
  await?: boolean;
}

/** Playback options for {@link GoofContext.audio}. */
export interface AudioPlayOptions {
  /**
   * Playback gain, `0`–`1`, default `1`.
   *
   * A clip mastered hot — an airhorn, an explosion — is deafening at unity next to a TTS line,
   * and a music bed wants to sit *under* speech at maybe `0.2`. The platform does not normalize
   * clips (it never decodes them), so this is the only lever on relative loudness.
   */
  gain?: number;
  /**
   * Loop until `goof.audio.stop(controlId)` is called. Default `false`.
   *
   * For a music bed held open across a segment. A looping clip never ends on its own, so a goof
   * that starts one owns stopping it — from a control handler, a cleanup function, or the
   * opposite state transition to the one that started it.
   */
  loop?: boolean;
  /**
   * Resolve when this clip has finished *playing*, rather than when it has been dispatched.
   *
   * Exists for the same shape `SpeakOptions.await` does: a goof that plays a fanfare and then
   * wants to speak over the silence after it, not during it. Without it a goof can only fire
   * both and hope.
   *
   * inferred: that this left a specific streamer ask half-done is one report, not a pattern.
   * The sequencing shape is the argument for the option existing.
   *
   * Off by default, and for the same reason `speak`'s is: a soundboard pad or an ambient
   * stinger fired from a handler should not block that handler until the clip ends, and
   * awaiting every clip by default would turn a fire-and-forget call into an accidental
   * queue. A goof opts in only when it is actually sequencing.
   *
   * Resolves when the clip is done **one way or another** — played out, stopped via
   * `goof.audio.stop`, superseded by a newer clip on the same control, or failed to load. A
   * walker that awaits must never be left hanging by a closed overlay or a missing asset, so
   * this is a completion signal, not a success signal.
   */
  await?: boolean;
}

export type LogLevel = "info" | "warn" | "error";

/**
 * Everything a goof may do. This object is *passed into* the goof's `start()`, never
 * imported by it.
 *
 * That is not a style preference. Architecture.md names sandboxed execution as the real
 * security boundary, and a sandboxed isolate cannot share a module-level registry with the
 * host process — so an import-and-look-up API shape would make the eventual sandbox
 * migration a rewrite of every goof ever generated. Passing one object in means that object
 * becomes an RPC proxy under a sandbox and generated code is untouched. It is also what
 * lets one compiled definition serve many instances at once, each with its own context.
 *
 * Note what is absent: no `streamerId` parameter anywhere. The context is already scoped to
 * one instance for one streamer, so a goof cannot name another streamer to reach them.
 *
 * `TPlatform` is the platform(s) the goof picked at generation time. It gates the
 * platform-specific namespaces: `goof.twitch` is on the type only for a goof that picked
 * `"twitch"`, and a bundle that picked no platform (`TPlatform = never`, the default) never
 * sees it. The generation prompt only shows a goof the namespaces its `TPlatform` includes,
 * so this is the type-level half of the same "fewer irrelevant primitives" rule.
 */
export interface GoofContext<TState = unknown, TPlatform extends PlatformId = never> {
  chat: {
    /**
     * Messages cross the platform's content filter before reaching a handler — applied on
     * ingestion for every goof that reads chat, not only those that speak it aloud, so a
     * goof cannot opt out and generated code cannot forget. A goof therefore never filters
     * chat itself.
     *
     * That filter currently passes everything through: the seam is built, the policy is
     * not. It is stated here anyway because this comment is part of what a goof is written
     * against, and "filter your own input" is the wrong instruction to have ever given.
     */
    onMessage(handler: (msg: ChatMessage) => void): Unsubscribe;
    send(text: string): Promise<void>;
  };

  pool: {
    /** Opt-in viewer pool, joined by typing `command` in chat. Persists across restarts. */
    create(command: string): Pool;
    /** Returns null on an empty pool — rerolling before anyone opted in is normal, not an error. */
    pickRandom(pool: Pool): Viewer | null;
  };

  tts: {
    /**
     * The platform generates the audio, delivers it to this instance's overlay, plays it,
     * and drives the audio-reactive animation. The goof never sees an audio URL and never
     * sets a `speaking` flag.
     *
     * Resolves when the speech has been dispatched to a channel, not when playback ends —
     * unless `opts.await` asks otherwise. The platform runs a fixed number of channels and
     * drops rather than queues without bound — late TTS is worse than no TTS on a live
     * stream — so a call may legitimately result in nothing being spoken.
     */
    speak(text: string, opts?: SpeakOptions): Promise<void>;
  };

  /**
   * Playing a clip the goof decides to play, as opposed to one the streamer presses a pad for.
   *
   * The pad case needs nothing here — an `audio` control plays its assigned clip on press
   * through the platform, and a pure soundboard is a goof with no `logic.ts` body and no
   * capability. This namespace is the other case: a fanfare when a viewer is picked, a sad
   * trombone when a board resets, a music bed under a segment. That is the goof acting on its
   * own initiative, so it is the `audio` capability — the same split as `chat:send` from
   * `chat:read`.
   *
   * The goof still never handles an audio URL. It names one of *its own* `audio` controls and
   * the platform resolves the clip the streamer assigned to it, plays it through the same
   * overlay-owned path `tts.speak` uses, and drives any bound animation. A control with no clip
   * assigned, or an id that is not an `audio` control, is a no-op that the streamer sees in the
   * panel log.
   */
  audio: {
    /**
     * Play the clip assigned to this goof's `audio` control `controlId`.
     *
     * Resolves when the clip has been dispatched to the overlay, not when playback ends —
     * unless `opts.await` asks otherwise. A control with no clip assigned, or an id that is
     * not an `audio` control, resolves immediately and plays nothing.
     */
    play(controlId: string, opts?: AudioPlayOptions): Promise<void>;
    /**
     * Stop a clip this goof started for `controlId` — the loop case. A clip that already
     * finished, or was never playing, stops nothing.
     */
    stop(controlId: string): void;
  };

  /**
   * Twitch-specific reach: viewer count, stream lifecycle, and channel events (raid, follow,
   * sub, gift, resub, cheer). Present only for a goof that picked `"twitch"` as its platform;
   * `never` otherwise, so a bundle that reaches for it without picking the platform is a type
   * error rather than a runtime surprise.
   *
   * See {@link TwitchContext}. Every method degrades to a logged no-op until the streamer has
   * finished connecting Twitch.
   */
  twitch: "twitch" extends TPlatform ? TwitchContext : never;

  state: {
    /** Rehydrated from storage on restart; the goof's declared initial state when fresh. */
    get(): TState;
    /**
     * Shallow top-level merge: each key in `patch` *replaces* the existing value rather than
     * being merged into it, so publishing an array replaces the array. Publishing is how
     * both the overlay and the control panel learn anything changed.
     *
     * Publish only in reaction to something — a control press, a chat message, an event.
     * `start` runs again on every restart, so publishing from its body resets the goof on
     * every boot; a goof keeps what it knows across a restart. Clearing is a control the
     * streamer presses: the platform derives a per-key reset from the state shape, so you
     * never write reset-on-start code.
     */
    publish(patch: Partial<TState>): Promise<void>;
  };

  controls: {
    /** Callable at any time. The panel re-renders to whatever the latest list is. */
    declare(list: ControlDescriptor[]): void;
    on(id: string, handler: (value: ControlValue) => void): Unsubscribe;
    /** For generated control families — `onPrefix("cell:", ...)` catches every cell. */
    onPrefix(
      prefix: string,
      handler: (id: string, value: ControlValue) => void
    ): Unsubscribe;
    /** The persisted value of a valued control, restored across restarts. */
    value(id: string): ControlValue | undefined;
    /**
     * Writes a valued control's value, as if the streamer had set it.
     *
     * Needed whenever a control *edits* something the goof also changes by other means: a
     * board's squares can be edited as text and shuffled, and without this the field would
     * go on showing what the streamer last typed while the board said something else. The
     * goof holds the truth, so the goof must be able to push it back into the field.
     *
     * Persists on the instance exactly like a press does, and deliberately does **not**
     * invoke the control's own handler — this is the goof writing, not a press to react to,
     * and dispatching would let a handler that calls `set` recurse forever.
     */
    set(id: string, value: ControlValue): void;
  };

  /** LLM-enabled goofs only. Static goofs never call this. */
  llm: {
    complete(prompt: string, opts?: LlmOptions): Promise<string>;
    /**
     * Asks for a value of a declared shape instead of prose, and returns it typed.
     *
     * Use this for anything whose answer is *used* rather than spoken — a stat change, a
     * ruling, a list of picks. `complete` is for the case where the text itself is the
     * product. The shape is a plain descriptor rather than a schema object; see
     * {@link ObjectSpec}.
     *
     * The platform states the shape to the model, enforces it on the way back, and retries
     * once if the model answers with something that does not fit. A second failure throws:
     * there is no meaningful value to invent, and a goof quietly proceeding on a fabricated
     * default is the failure this replaced.
     */
    generateObject<const TShape extends ObjectSpec>(
      prompt: string,
      shape: TShape,
      opts?: LlmOptions
    ): Promise<InferObject<TShape>>;
  };

  /**
   * Randomness, from the platform rather than from `Math.random`.
   *
   * Same contract as `Math.random`: a float in `[0, 1)`. The difference is who owns the
   * sequence. A goof that calls `Math.random` cannot be run twice the same way, and the one
   * thing that needs to run twice the same way is the goof's own test suite — a generated test
   * for a shuffle either asserts something so weak it proves nothing, or fails one run in
   * twenty. Inside a capped repair loop, an intermittent test is worse than no test: the loop
   * can converge by luck.
   *
   * Not a cryptographic source and not trying to be. Nothing a goof decides is a secret.
   */
  random(): number;

  /**
   * The current time in epoch milliseconds, from the platform rather than from `Date.now`.
   *
   * There for the same reason as {@link random}, and it covers the other half of what makes a
   * goof unreproducible: cooldowns, timestamps, and "has it been a minute yet". A test can
   * hold this still and step it, which is the only way to write "the second reroll inside the
   * cooldown does nothing" as an assertion rather than a sleep.
   */
  now(): number;

  log(level: LogLevel, message: string): void;
}

/**
 * A goof's `logic.ts` default export. May return a cleanup function, which the platform
 * calls when the instance is stopped — that is where a goof releases anything `start()`
 * created that the platform can't see, such as a timer.
 */
export type GoofStart<TState = unknown, TPlatform extends PlatformId = never> = (
  goof: GoofContext<TState, TPlatform>
) => void | (() => void) | Promise<void | (() => void)>;

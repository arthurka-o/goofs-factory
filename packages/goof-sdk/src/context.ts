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
  /** A speaker name the view must bind; if nothing binds it, the line plays with no avatar animation. */
  as?: string;
  /** A voice alias the goof invents (`"narrator"`), not a vendor voice id; an unbound alias falls back to the instance default voice. */
  voice?: string;
  /** Resolves when the line is done however it ends — played, superseded, dropped, or failed — so it is a completion signal, not a success signal. */
  await?: boolean;
}

/** Playback options for {@link GoofContext.audio}. */
export interface AudioPlayOptions {
  /** Playback gain, `0`–`1`, default `1`. The platform never normalizes clips, so this is the only lever on relative loudness. */
  gain?: number;
  /** A looping clip never ends on its own — the goof that starts one must stop it via `goof.audio.stop(controlId)`. */
  loop?: boolean;
  /** Resolves when the clip is done however it ends — played, stopped, superseded, or failed to load — so it is a completion signal, not a success signal. */
  await?: boolean;
}

export type LogLevel = "info" | "warn" | "error";

/** The context is scoped to one instance for one streamer, so no `streamerId` parameter exists and a goof cannot reach another streamer. */
export interface GoofContext<TState = unknown, TPlatform extends PlatformId = never> {
  chat: {
    /** Chat is filtered on ingestion before the handler runs, so a goof never filters chat itself. */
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
    /** Resolves on dispatch, not playback end, unless `opts.await`. The platform drops rather than queues, so a call may legitimately speak nothing. */
    speak(text: string, opts?: SpeakOptions): Promise<void>;
  };

  /** A control with no clip assigned, or an id that is not an `audio` control, is a no-op the streamer sees in the panel log. */
  audio: {
    /** Resolves on dispatch, not playback end, unless `opts.await`. A control with no clip assigned resolves immediately and plays nothing. */
    play(controlId: string, opts?: AudioPlayOptions): Promise<void>;
    /**
     * Stop a clip this goof started for `controlId` — the loop case. A clip that already
     * finished, or was never playing, stops nothing.
     */
    stop(controlId: string): void;
  };

  /** Every method degrades to a logged no-op until the streamer has finished connecting Twitch. */
  twitch: "twitch" extends TPlatform ? TwitchContext : never;

  state: {
    /** Rehydrated from storage on restart; the goof's declared initial state when fresh. */
    get(): TState;
    /**
     * Shallow top-level merge: each key in `patch` replaces the existing value.
     * Publishing from the `start()` body resets the goof on every boot; publish only in reaction to an event.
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
    /** Persists like a press but does not invoke the control's handler, so a handler that calls `set` cannot recurse forever. */
    set(id: string, value: ControlValue): void;
  };

  /** LLM-enabled goofs only. Static goofs never call this. */
  llm: {
    complete(prompt: string, opts?: LlmOptions): Promise<string>;
    /** The platform enforces the shape and retries once; a second mismatch throws rather than returning a fabricated default. */
    generateObject<const TShape extends ObjectSpec>(
      prompt: string,
      shape: TShape,
      opts?: LlmOptions
    ): Promise<InferObject<TShape>>;
  };

  /** Same contract as `Math.random`: a float in `[0, 1)`. Not a cryptographic source. */
  random(): number;

  /** Current time in epoch milliseconds from the platform, not `Date.now`, so a test can hold it still and step it. */
  now(): number;

  log(level: LogLevel, message: string): void;
}

/** May return a cleanup function, called when the instance stops — release anything `start()` created that the platform cannot see, such as a timer. */
export type GoofStart<TState = unknown, TPlatform extends PlatformId = never> = (
  goof: GoofContext<TState, TPlatform>
) => void | (() => void) | Promise<void | (() => void)>;

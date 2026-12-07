import type { LlmProvider } from "@goofs/llm";
import { ALL_CAPABILITIES } from "@goofs/goof-sdk";
import type {
  ChatSource,
  ControlDescriptor,
  ControlValue,
  GoofCapability,
  GoofContext,
  InferObject,
  LlmOptions,
  LogLevel,
  ObjectSpec,
  PlatformId,
  TwitchContext,
  TwitchSource,
  Unsubscribe,
  Viewer,
} from "@goofs/goof-sdk";
import type { SynthesisResult, TtsRegistry } from "@goofs/tts";
import { createTwitchIntegration } from "@goofs/twitch/abi";
import type { VoiceBinding } from "@goofs/types";
import { ClipDirector } from "./audio";
import { ControlRegistry } from "./controls";
import { createIntegrationNamespace } from "./dispatch";
import { describeSpec, objectToZod } from "./schema";
import { PoolRegistry } from "./pool";
import { GoofStateHandle } from "./state";
import { SpeechDirector, type Speech, type VoiceResolver } from "./tts";

/** Units are per-kind and stay separate (TTS characters, LLM input/output), and `provider` is required because rates differ per vendor. */
export interface MeteredUsage {
  kind: "tts" | "llm";
  /** The vendor actually called. */
  provider: string;
  /** For speech, `model` must be the provider's default voice id when no alias was bound, not undefined — an undefined model cannot be priced. */
  model?: string;
  /** The role the goof asked to speak as, so spend is answerable per voice, not just per goof. */
  voiceAlias?: string;
  /** TTS's billed unit. */
  characters?: number;
  /** An LLM's billed units. */
  inputTokens?: number;
  outputTokens?: number;
  /**
   * The prefix-cached subset of `inputTokens` — see `LlmUsage.cachedInputTokens`. Undefined
   * means the vendor did not report, which is not the same as nothing having been cached.
   */
  cachedInputTokens?: number;
}

export interface GoofContextDeps<TState> {
  chat: ChatSource;
  /** Absent means no platform picked or Twitch not connected yet: every `goof.twitch` method becomes a logged no-op. */
  twitch?: TwitchSource;
  /** Inject the LLM provider; never import `llmGenerateText` directly — a module-level call cannot be faked or sandboxed. */
  llm: LlmProvider;
  /** Already rehydrated by the caller — the goof's declared initial state if fresh. */
  initialState: TState;
  controlValues: Record<string, ControlValue>;
  restoredPool: Record<string, Viewer[]>;
  /** Every TTS vendor reachable here. Nothing above this line knows which ones they are. */
  ttsRegistry: TtsRegistry;
  /** Read at use time, not captured at setup: a panel rebinding must apply to the next line spoken. */
  voiceBindings: () => Record<string, VoiceBinding>;
  ttsChannels?: number;
  /** Absent means assume every capability; the `capabilities.ts` declaration only narrows what is allowed. */
  capabilities?: readonly GoofCapability[];

  onStateChange: (next: TState) => void | Promise<void>;
  onControlsChange: (list: ControlDescriptor[]) => void;
  onControlValuesChange: (values: Record<string, ControlValue>) => void;
  onPoolChange: (pools: Record<string, Viewer[]>) => void;
  onSpeech: (speech: Speech) => void;
  /** `id` must match the id later passed to `audioEnded`, so the overlay's report correlates to this dispatch. */
  onAudio: (clip: {
    controlId: string;
    url: string;
    gain?: number;
    loop?: boolean;
    id: string;
  }) => void;
  /** A goof called `goof.audio.stop`. */
  onAudioStop: (controlId: string) => void;
  onLog: (level: LogLevel, message: string) => void;
  /** Every metered call routes through here, attributed to one instance. */
  onMetered?: (usage: MeteredUsage) => void;
  /**
   * Fires before every metered call; it may throw (closed-beta spend guard), and the call never reaches the vendor.
   * Unset means every call goes through.
   */
  onPreCall?: (kind: "llm" | "tts") => void;
  /** Voice aliases this goof has actually asked for, so the panel can offer bindings. */
  onVoiceRequested?: (alias: string) => void;

  random?: () => number;
  now?: () => number;

  /** Receives every guarded handler promise; tests await what it collects to know a posted message was fully handled. */
  onPending?: (work: Promise<unknown>) => void;

  /** Test seams. Production leaves these unset. */
  storeAudio?: (result: SynthesisResult) => Promise<string>;
  estimateSpeechDurationMs?: (text: string) => number;
  /** How long `audio.play({ await: true })` waits for an `audioEnded` before giving up —
   *  `ClipDirectorOptions.awaitTimeoutMs`, threaded through for tests. */
  awaitClipTimeoutMs?: number;
}

/** What the runtime keeps after handing the context to a goof. */
export interface GoofRuntimeHandle<TState> {
  context: GoofContext<TState, PlatformId>;
  state: GoofStateHandle<TState>;
  dispatchControl(controlId: string, value: ControlValue): boolean;
  speechEnded(speechId: string): void;
  /** Same idea as {@link speechEnded}, for a clip played through `goof.audio.play`. */
  audioEnded(clipId: string): void;
  currentControls(): ControlDescriptor[];
  currentControlValues(): Record<string, ControlValue>;
  /** Restores a snapshot of control values with no handler dispatch — a replayed take's `press()` calls would otherwise change the live instance. */
  replaceControlValues(values: Record<string, ControlValue>): void;
  currentPool(): Record<string, Viewer[]>;
  dispose(): void;
}

export function createGoofContext<TState>(
  deps: GoofContextDeps<TState>
): GoofRuntimeHandle<TState> {
  const subscriptions: Unsubscribe[] = [];

  /** Undeclared capabilities only warn — nothing is withheld or thrown; warnings dedupe per instance per capability. */
  const declared = new Set<string>(deps.capabilities ?? ALL_CAPABILITIES);
  const warned = new Set<string>();
  const useCapability = (name: string): void => {
    if (declared.has(name) || warned.has(name)) return;
    warned.add(name);
    deps.onLog("warn", `Used capability "${name}" without declaring it in capabilities.ts`);
  };

  /** Same once-per-instance discipline as `useCapability`, for `goof.audio.play` misfires. */
  const clipWarned = new Set<string>();
  const warnOnceAboutClip = (controlId: string, message: string): void => {
    if (clipWarned.has(controlId)) return;
    clipWarned.add(controlId);
    deps.onLog("warn", message);
  };

  const random = deps.random ?? Math.random;
  const now = deps.now ?? Date.now;

  const state = new GoofStateHandle<TState>(deps.initialState, deps.onStateChange);

  const controls = new ControlRegistry({
    restoredValues: deps.controlValues,
    onDeclare: deps.onControlsChange,
    onValueChange: deps.onControlValuesChange,
  });

  const pools = new PoolRegistry({
    chat: deps.chat,
    restored: deps.restoredPool,
    onChange: deps.onPoolChange,
    random,
  });

  /** An unbound alias resolves to undefined, which the director reads as the default vendor's default voice. */
  const resolveVoice: VoiceResolver = (alias) =>
    alias === undefined ? undefined : deps.voiceBindings()[alias];

  const speech = new SpeechDirector({
    channels: deps.ttsChannels,
    registry: deps.ttsRegistry,
    resolveVoice,
    deliver: deps.onSpeech,
    storeAudio: deps.storeAudio,
    estimateDurationMs: deps.estimateSpeechDurationMs,
    onVoiceRequested: deps.onVoiceRequested,
    onPreCall: () => deps.onPreCall?.("tts"),
    onMetered: (usage) =>
      deps.onMetered?.({
        kind: "tts",
        provider: usage.provider,
        model: usage.voiceId,
        voiceAlias: usage.alias,
        characters: usage.characters,
      }),
    onError: (err) =>
      deps.onLog("error", `TTS failed: ${err instanceof Error ? err.message : String(err)}`),
  });

  const clips = new ClipDirector({
    deliver: deps.onAudio,
    awaitTimeoutMs: deps.awaitClipTimeoutMs,
  });

  const twitch = createIntegrationNamespace(
    createTwitchIntegration({ source: deps.twitch, onLog: deps.onLog }),
    { useCapability, guard }
  );

  async function generateObject<const TShape extends ObjectSpec>(
    prompt: string,
    shape: TShape,
    opts?: LlmOptions
  ): Promise<InferObject<TShape>> {
    useCapability("llm");

    const schema = objectToZod(shape);
    const withShape = `${prompt}\n\nAnswer with an object of exactly this shape:\n${describeSpec(shape)}`;

    // At most one retry: two failures mean the prompt cannot be satisfied, and a third call is pure spend.
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // Pre-call spend guard — closed-beta limit. Throws on the streamer's daily cap so a
        // long-running goof stops cleanly rather than running up the bill.
        deps.onPreCall?.("llm");
        const result = await deps.llm.generateObject({
          prompt: withShape,
          system: opts?.system,
          schema,
          // `maxOutputTokens` must be forwarded: a truncated structured answer is unparseable JSON, so the ceiling is a correctness control.
          maxOutputTokens: opts?.maxOutputTokens,
          // Spread, not assign: an unset temperature must stay absent so the vendor's own default applies.
          ...(opts?.temperature === undefined ? {} : { temperature: opts.temperature }),
        });
        deps.onMetered?.({
          kind: "llm",
          provider: result.usage.provider,
          model: result.usage.model,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          // Spread rather than assigned, so "the vendor did not report" stays *absent* rather
          // than becoming an explicit undefined. Same distinction the column keeps.
          ...(result.usage.cachedInputTokens === undefined
            ? {}
            : { cachedInputTokens: result.usage.cachedInputTokens }),
        });
        return result.object as InferObject<TShape>;
      } catch (err) {
        lastError = err;
        if (attempt === 0) {
          deps.onLog(
            "warn",
            "The model did not answer in the requested shape; asking once more. " +
              `(${err instanceof Error ? err.message : String(err)})`
          );
        }
      }
    }
    throw lastError;
  }

  /**
   * Goof handlers must go through `guard`: an escaping throw hits the chat emit loop; an escaping rejection exits Node.
   * Contained, not swallowed — it lands in the instance log.
   */
  function guard<TArgs extends unknown[]>(
    what: string,
    handler: (...args: TArgs) => unknown
  ): (...args: TArgs) => void {
    const report = (err: unknown) =>
      deps.onLog("error", `${what} failed: ${err instanceof Error ? err.message : String(err)}`);

    return (...args: TArgs) => {
      try {
        const result = handler(...args);
        if (result instanceof Promise) {
          // Attach the `catch` before publishing and outside the optional call: `a?.(b)` skips `b` when `a` is nullish, so containment would silently stop in production.
          const contained = result.catch(report);
          deps.onPending?.(contained);
        }
      } catch (err) {
        report(err);
      }
    };
  }

  const context: GoofContext<TState, PlatformId> = {
    chat: {
      onMessage(handler) {
        useCapability("chat:read");
        const unsubscribe = deps.chat.onMessage(guard("A chat handler", handler));
        subscriptions.push(unsubscribe);
        return unsubscribe;
      },
      // `chat.send` posts under the streamer's own account, indistinguishable from a user message — a different act from `chat:read`.
      send(text) {
        useCapability("chat:send");
        return deps.chat.sendMessage(text);
      },
    },

    pool: {
      create: (command) => {
        useCapability("pool");
        return pools.create(command);
      },
      // `pickRandom` is not a reach: it reads a pool the goof already holds. Only `create`,
      // which subscribes to chat, actually acquires anything.
      pickRandom: (pool) => pools.pickRandom(pool),
    },

    tts: {
      speak: (text, opts) => {
        useCapability("tts");
        return speech.speak(text, opts);
      },
    },

    audio: {
      // A control with no assigned clip, or one that is not an `audio` control, logs a warning and broadcasts nothing; warnings dedupe per control.
      play: (controlId, opts) => {
        useCapability("audio");

        const descriptor = controls.currentDescriptors().find((d) => d.id === controlId);
        if (descriptor && descriptor.kind !== "audio") {
          warnOnceAboutClip(
            controlId,
            `audio.play("${controlId}"): that control is a ${descriptor.kind}, not an audio control`
          );
          return Promise.resolve();
        }

        const url = controls.value(controlId);
        if (typeof url !== "string" || url === "") {
          warnOnceAboutClip(
            controlId,
            `audio.play("${controlId}"): no clip is assigned to that control yet`
          );
          return Promise.resolve();
        }

        return clips.play(
          { controlId, url, gain: opts?.gain, loop: opts?.loop },
          { await: opts?.await }
        );
      },
      stop: (controlId) => {
        useCapability("audio");
        deps.onAudioStop(controlId);
      },
    },

    twitch: twitch.namespace as TwitchContext,

    state: {
      get: () => state.get(),
      publish: (patch) => state.publish(patch),
    },

    controls: {
      declare: (list) => controls.declare(list),
      on: (id, handler) => {
        const unsubscribe = controls.on(id, guard(`The handler for control "${id}"`, handler));
        subscriptions.push(unsubscribe);
        return unsubscribe;
      },
      onPrefix: (prefix, handler) => {
        const unsubscribe = controls.onPrefix(
          prefix,
          guard(`The handler for controls matching "${prefix}"`, handler)
        );
        subscriptions.push(unsubscribe);
        return unsubscribe;
      },
      value: (id) => controls.value(id),
      set: (id, value) => controls.set(id, value),
    },

    llm: {
      async complete(prompt, opts) {
        useCapability("llm");

        deps.onPreCall?.("llm");
        const result = await deps.llm.generateText({
          prompt,
          system: opts?.system,
          maxOutputTokens: opts?.maxOutputTokens,
          // Same convention as the structured path above: a temperature nobody asked for stays
          // *absent*, so the vendor's default is what answers.
          ...(opts?.temperature === undefined ? {} : { temperature: opts.temperature }),
        });
        deps.onMetered?.({
          kind: "llm",
          provider: result.usage.provider,
          model: result.usage.model,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          // Spread rather than assigned, so "the vendor did not report" stays *absent* rather
          // than becoming an explicit undefined. Same distinction the column keeps.
          ...(result.usage.cachedInputTokens === undefined
            ? {}
            : { cachedInputTokens: result.usage.cachedInputTokens }),
        });
        return result.text;
      },

      generateObject,
    },

    random: () => random(),
    now: () => now(),

    log: (level, message) => deps.onLog(level, message),
  };

  return {
    context,
    state,
    dispatchControl: (controlId, value) => controls.dispatch(controlId, value),
    speechEnded: (speechId) => speech.speechEnded(speechId),
    audioEnded: (clipId) => clips.audioEnded(clipId),
    currentControls: () => controls.currentDescriptors(),
    currentControlValues: () => controls.currentValues(),
    replaceControlValues: (values) => controls.replace(values),
    currentPool: () => pools.snapshot(),
    dispose() {
      for (const unsubscribe of subscriptions) unsubscribe();
      subscriptions.length = 0;
      speech.dispose();
      clips.dispose();
      twitch.dispose();
      pools.dispose();
      controls.dispose();
    },
  };
}

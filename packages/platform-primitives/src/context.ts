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

/**
 * Every metered call routes through one shape, attributed to one instance. `provider` is
 * part of it — and required — because rates differ per vendor: accounting that only counted
 * characters would silently misprice the moment the provider changed, and switching TTS
 * vendor is a config rebind here by design, so that moment is expected.
 *
 * The billed units are per-kind and stay apart rather than collapsing into one `units`
 * number. TTS bills characters; an LLM bills input and output at different rates, so a single
 * total could not be priced back out.
 */
export interface MeteredUsage {
  kind: "tts" | "llm";
  /** The vendor actually called. */
  provider: string;
  /**
   * The provider-side SKU the rate hangs off: an LLM model id, or the concrete voice id for
   * speech. Always the thing the vendor actually billed — for speech that means the
   * provider's default when no alias was bound, not undefined, or the row cannot be priced.
   */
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
  /**
   * The platform-side source behind `goof.twitch` — the real EventSub + Helix source, the
   * simulated one a rehearsal drives, or the per-instance router between them.
   *
   * Optional, and **absent means the goof picked no platform, or Twitch is not connected yet**:
   * every `goof.twitch` method becomes a logged no-op, the
   * same shape as `goof.audio.play` on an unassigned control. A goof that did pick Twitch but
   * whose streamer has not finished OAuth still gets a context built without this, so nothing
   * needs to special-case it.
   */
  twitch?: TwitchSource;
  /**
   * The model behind `goof.llm.complete`, **passed in** rather than imported.
   *
   * This was the one place the capability-passing rule was broken: `llmGenerateText` was
   * called as a module-level function while chat and TTS were both injected, which meant the
   * LLM was the only capability that could not be swapped, faked, or reasoned about from
   * outside. It also could not have survived the sandbox boundary that the whole
   * pass-it-in shape exists to make possible.
   *
   * Resolving to `@goofs/llm`'s fixture when no key is set is what keeps this credential-free
   * on a fresh checkout, on the same terms as the TTS registry directly above.
   */
  llm: LlmProvider;
  /** Already rehydrated by the caller — the goof's declared initial state if fresh. */
  initialState: TState;
  controlValues: Record<string, ControlValue>;
  restoredPool: Record<string, Viewer[]>;
  /** Every TTS vendor reachable here. Nothing above this line knows which ones they are. */
  ttsRegistry: TtsRegistry;
  /**
   * Instance config: voice alias -> the vendor and voice bound to that role. Read live rather
   * than captured, so rebinding from the panel takes effect on the next line spoken without
   * the streamer restarting a goof mid-segment.
   */
  voiceBindings: () => Record<string, VoiceBinding>;
  ttsChannels?: number;
  /**
   * What the bundle declared in `capabilities.ts`.
   *
   * Optional, and absent means "assume everything" — that keeps every existing caller working
   * and means a context built without a bundle behind it (a test, a REPL) never warns about
   * something it had no way to declare. The fixtures always pass theirs.
   */
  capabilities?: readonly GoofCapability[];

  onStateChange: (next: TState) => void | Promise<void>;
  onControlsChange: (list: ControlDescriptor[]) => void;
  onControlValuesChange: (values: Record<string, ControlValue>) => void;
  onPoolChange: (pools: Record<string, Viewer[]>) => void;
  onSpeech: (speech: Speech) => void;
  /**
   * A goof triggered a clip through `goof.audio.play`. The clip URL is resolved here — from
   * the named control's assigned value — so the runtime only fans it out, exactly as it does
   * for {@link GoofContextDeps.onSpeech}. Carries `id` so the overlay's `audioEnded` report can
   * be correlated back to this dispatch, the same role `onSpeech`'s `id` plays.
   */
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
   * Fires *before* every metered call — LLM `complete`, LLM `generateObject`, and every TTS
   * `speak`. The platform wires this to the closed-beta spend guard: a streamer who has used
   * their daily token limit sees this throw, and the call never reaches the vendor.
   *
   * Optional. A test or a `fixture` deployment leaves it unset and every call goes through.
   * The shape is intentional: throwing is the action, and the context's existing `guard`
   * wrapper turns the throw into the right kind of log + error surface for the goof.
   */
  onPreCall?: (kind: "llm" | "tts") => void;
  /** Voice aliases this goof has actually asked for, so the panel can offer bindings. */
  onVoiceRequested?: (alias: string) => void;

  /**
   * What `goof.random` and `goof.now` return, and what `pool.pickRandom` draws from.
   *
   * Optional, defaulting to the real ones, so nothing that builds a context has to care —
   * production never passes them. They exist so a goof's own test suite can seed the sequence
   * and hold the clock still; see the comments on `GoofContext.random` for why a goof does not
   * simply call `Math.random` itself.
   */
  random?: () => number;
  now?: () => number;

  /**
   * Every guarded handler promise, as it is created.
   *
   * A goof's handlers are fire-and-forget by design — nothing above `guard` awaits them, which
   * is what keeps one goof's slow turn from blocking the chat source's emit loop. That leaves
   * a test with no way to know when a message it posted has been fully handled, so the test
   * driver takes this seam and awaits what it collects. Production leaves it unset and the
   * behaviour is unchanged.
   */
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
  /**
   * The overlay reporting that a line stopped playing, forwarded to the speech director.
   * On the handle rather than on the context because it is the platform talking to itself —
   * a goof asks to be sequenced and is never told how the platform knows.
   */
  speechEnded(speechId: string): void;
  /** Same idea as {@link speechEnded}, for a clip played through `goof.audio.play`. */
  audioEnded(clipId: string): void;
  currentControls(): ControlDescriptor[];
  currentControlValues(): Record<string, ControlValue>;
  /**
   * Put a snapshot of control values back, no handler dispatch. For the runtime restoring what
   * a streamer had after a take borrowed the instance — a take replays its own `press()` calls
   * for real, including any that assign a valued control (a clip, a label), so those become
   * genuine changes to the live instance unless something puts the old ones back.
   */
  replaceControlValues(values: Record<string, ControlValue>): void;
  currentPool(): Record<string, Viewer[]>;
  dispose(): void;
}

/**
 * Builds the one object a goof is given, and the handle the platform keeps.
 *
 * One context per *instance*, so a single compiled definition can be started many times —
 * once per streamer running it — with fully independent state. The first build's
 * module-level `Map<streamerId, session>` that goof code reached into by id could not have
 * supported that at all, and could not survive an isolate boundary either.
 */
export function createGoofContext<TState>(
  deps: GoofContextDeps<TState>
): GoofRuntimeHandle<TState> {
  const subscriptions: Unsubscribe[] = [];

  /**
   * Warn-only, deliberately. Nothing is withheld and nothing throws, so this change cannot
   * break a goof mid-stream — the point of this pass is to land the *declaration*, which is
   * the expensive thing to change once bundles are generated and stored. Withholding
   * undeclared capabilities and typing `GoofContext` as a `Pick` over them both want the
   * pre-M6 dry-run first, which is what reveals whether the real capability set is four
   * namespaces or seventy.
   *
   * Once per instance per capability: a goof calling an undeclared `chat.onMessage` on every
   * message would otherwise turn the panel's log into a denial of service against itself.
   * Routing through `onLog` means the streamer sees it in the panel for free.
   */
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

  /**
   * Alias -> `{ provider, voiceId }`, from instance config. An unbound alias resolves to
   * undefined, which the director reads as "the default vendor's default voice" — so a
   * config gap degrades to a different-sounding voice rather than to a runtime failure.
   */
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
    { useCapability, onLog: deps.onLog, guard }
  );

  /**
   * Written as a named generic rather than inline on the context object so the descriptor's
   * type parameter survives: the provider hands back a value typed by the Zod schema we
   * built, and this is the one place that value is re-stated as the type the *goof* declared.
   */
  async function generateObject<const TShape extends ObjectSpec>(
    prompt: string,
    shape: TShape,
    opts?: LlmOptions
  ): Promise<InferObject<TShape>> {
    useCapability("llm");

    const schema = objectToZod(shape);
    // Restated in the prompt as well as enforced on the way back. Both are generated from the
    // one descriptor, which is the property the hand-written version could not have: there,
    // the shape lived in a prompt string *and* in the parsing code, and nothing related the
    // two, so a repair round could edit one and silently leave the other behind.
    const withShape = `${prompt}\n\nAnswer with an object of exactly this shape:\n${describeSpec(shape)}`;

    // One retry, and only one. A model that answers off-shape usually answers on-shape the
    // second time, and absorbing that is the point of the primitive — the alternative is every
    // goof inventing its own fallback, which is what this replaced. Two failures means a
    // prompt that cannot be satisfied, and a third call would just be spend.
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
          // The ceiling the goof asked for, forwarded. It used to be dropped here while the
          // sibling `complete` path forwarded it, so a goof that asked for a short structured
          // answer got the vendor's default instead — and a truncated structured answer is
          // unparseable JSON, not a short one. That makes the ceiling a correctness control
          // rather than a tuning knob.
          maxOutputTokens: opts?.maxOutputTokens,
          // Spread rather than assigned, so "the goof asked for no temperature" stays *absent*
          // rather than becoming an explicit undefined: a vendor's default is the answer to a
          // control nobody set.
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
   * Wraps a callback the *goof* wrote and the *platform* calls.
   *
   * Without this, a handler that throws — or an async one whose promise rejects — escapes into
   * whatever happened to be calling it. For a chat handler that is the chat source's emit
   * loop; for an async one it is an unhandled rejection, and nothing above installs a process
   * handler for those, so Node exits. One goof's bad turn would take down every goof for every
   * streamer on the box.
   *
   * It became urgent with `llm.generateObject`, whose whole contract is that it throws when a
   * model will not answer in shape — but `llm.complete` could always do the same, and no goof
   * had called it yet, so the hole had never been stood on. Contained here rather than at each
   * call site because the context *is* the boundary between platform and goof: anything
   * crossing it in this direction is untrusted by construction.
   *
   * Contained, not swallowed: it lands in the instance's log, which is the panel's error
   * surface and M7's raw material.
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
          // Attached before it is published, and never inside the optional call: `a?.(b)`
          // does not evaluate `b` when `a` is nullish, so containment would silently stop
          // happening in production — where `onPending` is always unset. `catch` is what
          // contains the rejection, and what it returns is a promise safe to await, since
          // that one never rejects.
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
      // Deliberately not the same capability as reading. This posts under the streamer's own
      // account, indistinguishable to viewers from something they typed themselves, which is a
      // different kind of act from observing — see `GoofCapability`.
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
      // The clip is resolved here rather than in the runtime: `controls` already holds the
      // assigned value and the declared kind, and keeping the lookup on this side means the
      // runtime's fan-out is the same one-liner speech gets. A goof naming a control that has
      // no clip, or one that is not an `audio` control, is told in its own log and nothing is
      // broadcast.
      //
      // Warnings are deduped per control the same way `useCapability` is: a goof calling
      // `audio.play` on every pick with nothing assigned would otherwise fill the panel log
      // with one line per pick. The first is the useful one — "you meant to give this a
      // sound" — and the rest are noise.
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

        // Metered *after* the call, from what the vendor reported. Metering before it — which
        // is what this did — charged for calls that never happened, and charged them in prompt
        // characters: not the billed quantity, not the whole prompt (the system message is
        // absent), and blind to the completion, which is the expensive half.
        //
        // The goof still gets a string back. Usage is the platform's business and naming it in
        // the SDK would invite generated code to reason about its own cost.
        //
        // `onPreCall` is the closed-beta spend guard: throws on the streamer's daily cap so
        // a long-running goof stops cleanly rather than running up the bill.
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

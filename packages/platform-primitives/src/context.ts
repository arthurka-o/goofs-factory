import type { LlmProvider } from "@goofs/llm";
import { ALL_CAPABILITIES } from "@goofs/goof-sdk";
import type {
  ChatSource,
  ControlDescriptor,
  ControlValue,
  GoofCapability,
  GoofContext,
  LogLevel,
  Unsubscribe,
  Viewer,
} from "@goofs/goof-sdk";
import type { SynthesisResult, TtsRegistry } from "@goofs/tts";
import type { VoiceBinding } from "@goofs/types";
import { ControlRegistry } from "./controls";
import { PoolRegistry } from "./pool";
import { GoofStateHandle } from "./state";
import {
  normalizeVoiceBindings,
  SpeechDirector,
  type Speech,
  type VoiceResolver,
} from "./tts";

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
}

export interface GoofContextDeps<TState> {
  chat: ChatSource;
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
  onLog: (level: LogLevel, message: string) => void;
  /** Every metered call routes through here, attributed to one instance. */
  onMetered?: (usage: MeteredUsage) => void;
  /** Voice aliases this goof has actually asked for, so the panel can offer bindings. */
  onVoiceRequested?: (alias: string) => void;

  /** Test seams. Production leaves these unset. */
  storeAudio?: (result: SynthesisResult) => Promise<string>;
  estimateSpeechDurationMs?: (text: string) => number;
}

/** What the runtime keeps after handing the context to a goof. */
export interface GoofRuntimeHandle<TState> {
  context: GoofContext<TState>;
  state: GoofStateHandle<TState>;
  dispatchControl(controlId: string, value: ControlValue): boolean;
  /**
   * The overlay reporting that a line stopped playing, forwarded to the speech director.
   * On the handle rather than on the context because it is the platform talking to itself —
   * a goof asks to be sequenced and is never told how the platform knows.
   */
  speechEnded(speechId: string): void;
  currentControls(): ControlDescriptor[];
  currentControlValues(): Record<string, ControlValue>;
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
  const declared = new Set(deps.capabilities ?? ALL_CAPABILITIES);
  const warned = new Set<GoofCapability>();
  const useCapability = (name: GoofCapability): void => {
    if (declared.has(name) || warned.has(name)) return;
    warned.add(name);
    deps.onLog("warn", `Used capability "${name}" without declaring it in capabilities.ts`);
  };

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

  const context: GoofContext<TState> = {
    chat: {
      onMessage(handler) {
        useCapability("chat");
        const unsubscribe = deps.chat.onMessage(handler);
        subscriptions.push(unsubscribe);
        return unsubscribe;
      },
      send(text) {
        useCapability("chat");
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

    state: {
      get: () => state.get(),
      publish: (patch) => state.publish(patch),
    },

    controls: {
      declare: (list) => controls.declare(list),
      on: (id, handler) => {
        const unsubscribe = controls.on(id, handler);
        subscriptions.push(unsubscribe);
        return unsubscribe;
      },
      onPrefix: (prefix, handler) => {
        const unsubscribe = controls.onPrefix(prefix, handler);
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
        const result = await deps.llm.generateText({
          prompt,
          system: opts?.system,
          maxOutputTokens: opts?.maxOutputTokens,
        });
        deps.onMetered?.({
          kind: "llm",
          provider: result.usage.provider,
          model: result.usage.model,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
        });
        return result.text;
      },
    },

    log: (level, message) => deps.onLog(level, message),
  };

  return {
    context,
    state,
    dispatchControl: (controlId, value) => controls.dispatch(controlId, value),
    speechEnded: (speechId) => speech.speechEnded(speechId),
    currentControls: () => controls.currentDescriptors(),
    currentControlValues: () => controls.currentValues(),
    currentPool: () => pools.snapshot(),
    dispose() {
      for (const unsubscribe of subscriptions) unsubscribe();
      subscriptions.length = 0;
      speech.dispose();
      pools.dispose();
      controls.dispose();
    },
  };
}

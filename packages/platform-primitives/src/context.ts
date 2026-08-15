import { llmGenerateText } from "@goofs/llm";
import type {
  ChatSource,
  ControlDescriptor,
  ControlValue,
  GoofContext,
  LlmOptions,
  LogLevel,
  Unsubscribe,
  Viewer,
} from "@goofs/goof-sdk";
import { ControlRegistry } from "./controls";
import { PoolRegistry } from "./pool";
import { GoofStateHandle } from "./state";
import { SpeechDirector, type Speech, type TtsResult } from "./tts";

export interface MeteredUsage {
  kind: "tts" | "llm";
  characters?: number;
  voiceId?: string;
  promptChars?: number;
}

export interface GoofContextDeps<TState> {
  chat: ChatSource;
  /** Already rehydrated by the caller — the goof's declared initial state if fresh. */
  initialState: TState;
  controlValues: Record<string, ControlValue>;
  restoredPool: Record<string, Viewer[]>;
  defaultVoiceId: string;
  ttsChannels?: number;

  onStateChange: (next: TState) => void | Promise<void>;
  onControlsChange: (list: ControlDescriptor[]) => void;
  onControlValuesChange: (values: Record<string, ControlValue>) => void;
  onPoolChange: (pools: Record<string, Viewer[]>) => void;
  onSpeech: (speech: Speech) => void;
  onLog: (level: LogLevel, message: string) => void;
  /** Every metered call routes through here, attributed to one instance. */
  onMetered?: (usage: MeteredUsage) => void;

  /** Test seams. Production leaves these unset. */
  synthesize?: (text: string, voiceId: string) => Promise<TtsResult>;
  estimateSpeechDurationMs?: (text: string) => number;
  complete?: (prompt: string, opts?: LlmOptions) => Promise<string>;
}

/** What the runtime keeps after handing the context to a goof. */
export interface GoofRuntimeHandle<TState> {
  context: GoofContext<TState>;
  state: GoofStateHandle<TState>;
  dispatchControl(controlId: string, value: ControlValue): boolean;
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

  const speech = new SpeechDirector({
    channels: deps.ttsChannels,
    defaultVoiceId: deps.defaultVoiceId,
    deliver: deps.onSpeech,
    synthesize: deps.synthesize,
    estimateDurationMs: deps.estimateSpeechDurationMs,
    onMetered: (usage) =>
      deps.onMetered?.({ kind: "tts", characters: usage.characters, voiceId: usage.voiceId }),
    onError: (err) =>
      deps.onLog("error", `TTS failed: ${err instanceof Error ? err.message : String(err)}`),
  });

  const complete =
    deps.complete ??
    ((prompt: string, opts?: LlmOptions) =>
      llmGenerateText({
        prompt,
        system: opts?.system,
        maxOutputTokens: opts?.maxOutputTokens,
      }));

  const context: GoofContext<TState> = {
    chat: {
      onMessage(handler) {
        const unsubscribe = deps.chat.onMessage(handler);
        subscriptions.push(unsubscribe);
        return unsubscribe;
      },
      send(text) {
        return deps.chat.sendMessage(text);
      },
    },

    pool: {
      create: (command) => pools.create(command),
      pickRandom: (pool) => pools.pickRandom(pool),
    },

    tts: {
      speak: (text, opts) => speech.speak(text, opts),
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
    },

    llm: {
      async complete(prompt, opts) {
        deps.onMetered?.({ kind: "llm", promptChars: prompt.length });
        return complete(prompt, opts);
      },
    },

    log: (level, message) => deps.onLog(level, message),
  };

  return {
    context,
    state,
    dispatchControl: (controlId, value) => controls.dispatch(controlId, value),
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

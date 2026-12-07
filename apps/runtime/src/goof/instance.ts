import { randomUUID } from "node:crypto";
import type { Db, GoofDefinitionRow, GoofDefinitionVersionRow, GoofInstanceRow } from "@goofs/db";
import { createGoofContext, type GoofRuntimeHandle } from "@goofs/platform-primitives";
import type { LlmProvider } from "@goofs/llm";
import type { SynthesisResult, TtsRegistry } from "@goofs/tts";
import type {
  ChatSource,
  ControlDescriptor,
  ControlValue,
  GoofTestCase,
  LogLevel,
  PlatformId,
  PlayedClip,
  TwitchSource,
  Unsubscribe,
  Viewer,
} from "@goofs/goof-sdk";
import type { GoofStateSnapshot, RuntimeEvent, VoiceBinding } from "@goofs/types";
import type { CompiledBundle } from "./loader";
import { InstancePersistence } from "./persistence";
import { TakeSession, pinnableLlm } from "./take-session";
import { recordUsage, type UsageAttribution } from "./usage";
import { tokenBudgetError } from "../limits";

/** State pushes are coalesced to ~frame rate; pushing per chat message instead would surface as the streamer's dropped frames. */
const BROADCAST_INTERVAL_MS = 33;

export interface InstanceRuntimeDeps {
  db: Db;
  instance: GoofInstanceRow;
  definition: GoofDefinitionRow;
  version: GoofDefinitionVersionRow;
  compiled: CompiledBundle;
  chat: ChatSource;
  /** Optional: wired to the simulated Twitch source in `test`/`dry`, the real one in `live`; omitted without a manager, `goof.twitch` calls degrade to a logged no-op. */
  twitch?: TwitchSource;
  broadcast: (event: RuntimeEvent) => void;
  ttsRegistry: TtsRegistry;
  llm: LlmProvider;

  /** Test seams. Production leaves these unset. */
  coalesceMs?: number;
  broadcastIntervalMs?: number;
  storeAudio?: (result: SynthesisResult) => Promise<string>;
  estimateSpeechDurationMs?: (text: string) => number;
}

export class GoofInstanceRuntime {
  readonly instanceId: string;

  private readonly durable: InstancePersistence;
  private handle: GoofRuntimeHandle<Record<string, unknown>> | null = null;
  private cleanup: (() => void) | null = null;

  private stateVersion: number;
  private data: unknown;
  private controls: ControlDescriptor[];
  private pool: Record<string, Viewer[]>;
  private controlValues: Record<string, ControlValue>;
  private voiceBindings: Record<string, VoiceBinding>;
  /** Aliases the goof has actually asked to speak as — observed, not declared, so it can't drift. */
  private requestedVoices = new Set<string>();
  private running = false;
  /** Whether the last teardown actually did anything, so stop() only persists a real stop. */
  private wasTornDown = false;

  private broadcastTimer: NodeJS.Timeout | null = null;
  private queuedState = false;

  private readonly takeSession: TakeSession;

  /** A short ring of the goof's own log lines, so a case's `logs()` has something to read. */
  private logRing: { level: string; message: string }[] = [];
  /** Broadcasts every message the goof sees to the panel's chat feed. */
  private chatTap: Unsubscribe | null = null;

  constructor(private readonly deps: InstanceRuntimeDeps) {
    this.instanceId = deps.instance.id;
    this.durable = new InstancePersistence(deps.db, deps.instance.id, deps.coalesceMs);

    const persisted = this.durable.loadSnapshot();
    this.stateVersion = persisted?.version ?? 0;
    // `initialState` is a module-level constant shared by every instance of a definition; clone it or instances will mutate each other's state.
    this.data = persisted ? persisted.data : structuredClone(deps.compiled.initialState);
    this.controls = persisted?.controls ?? deps.version.controlsManifest ?? [];
    this.pool = persisted?.pool ?? {};
    this.controlValues = deps.instance.controlValues ?? {};
    this.voiceBindings = deps.instance.voiceBindings;

    this.takeSession = new TakeSession(
      {
        liveState: () => this.data,
        liveControls: () => this.controls,
        livePool: () => this.handle?.currentPool() ?? this.pool,
        liveLogs: () => this.logRing.map((entry) => ({ ...entry })),
        liveControlValues: () => this.controlValues,
      },
      deps.compiled.tests
    );
  }

  isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.running) return;

    const handle = createGoofContext<Record<string, unknown>>({
      chat: this.deps.chat,
      twitch: this.deps.twitch,
      // Capabilities come from the compiled bundle, not the version row — the code about to run is the authority on what it declared.
      capabilities: this.deps.compiled.capabilities,
      initialState: (this.data ?? {}) as Record<string, unknown>,
      controlValues: this.controlValues,
      restoredPool: this.pool,
      ttsRegistry: this.deps.ttsRegistry,
      llm: pinnableLlm(this.deps.llm, () => this.takeSession.pinnedLlmQueue()),
      voiceBindings: () => this.voiceBindings,
      now: () => this.takeSession.now(),
      random: () => this.takeSession.random(),
      storeAudio: this.deps.storeAudio,
      estimateSpeechDurationMs: this.deps.estimateSpeechDurationMs,
      onVoiceRequested: (alias) => this.requestedVoices.add(alias),

      // Spend guard: throws before every LLM call and TTS synthesis once the streamer's daily cap is hit; generated code is not expected to catch it.
      onPreCall: () => {
        const err = tokenBudgetError(this.deps.db, this.attribution().streamerId);
        if (err) {
          this.log("error", err);
          throw new Error(err);
        }
      },

      onStateChange: (next) => {
        this.data = next;
        this.stateVersion += 1;
        this.durable.update({ version: this.stateVersion, data: next });
        this.queueStateBroadcast();
      },
      onControlsChange: (list) => {
        this.controls = list;
        this.durable.update({ controls: list });
        this.deps.broadcast({
          type: "controls",
          goofInstanceId: this.instanceId,
          controls: list,
        });
      },
      onControlValuesChange: (values) => {
        this.controlValues = values;
        this.durable.update({ controlValues: values });
      },
      onPoolChange: (pools) => {
        this.pool = pools;
        this.durable.update({ pool: pools });
      },

      // Ephemeral: nothing to mirror and nothing to persist, so speech is pure fan-out. This
      // shape stays a one-liner however many primitives there are.
      onSpeech: (speech) => {
        this.takeSession.collectSpeech(speech.text, speech.speaker);
        this.deps.broadcast({
          type: "speech",
          goofInstanceId: this.instanceId,
          speaker: speech.speaker,
          audioUrl: speech.audioUrl,
          text: speech.text,
          speechId: speech.id,
        });
      },

      onAudio: (clip) => {
        this.takeSession.collectClip(clip);
        this.deps.broadcast({
          type: "audio",
          goofInstanceId: this.instanceId,
          url: clip.url,
          controlId: clip.controlId,
          id: clip.id,
          ...(clip.gain === undefined ? {} : { gain: clip.gain }),
          ...(clip.loop ? { loop: true } : {}),
        });
      },
      onAudioStop: (controlId) => {
        this.takeSession.collectAudioStop(controlId);
        this.deps.broadcast({ type: "audioStop", goofInstanceId: this.instanceId, controlId });
      },
      onLog: (level, message) => this.log(level, message),

      onPending: (work) => {
        this.takeSession.trackPending(work);
      },

      // Metered calls are already rate-limited, so the usage row is written synchronously.
      // Failures are logged only — an escaping error would read as "TTS failed" and drop the line.
      onMetered: (usage) => {
        try {
          recordUsage(this.deps.db, this.attribution(), usage);
        } catch (err) {
          this.log(
            "error",
            `Failed to record usage: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      },
    });

    this.handle = handle;

    this.chatTap = this.deps.chat.onMessage((message) => {
      this.deps.broadcast({ type: "chat", goofInstanceId: this.instanceId, message });
    });

    const result = await this.deps.compiled.start(handle.context);
    this.cleanup = typeof result === "function" ? result : null;

    this.running = true;
    this.persistRunning(true);
    this.deps.broadcast({
      type: "lifecycle",
      goofInstanceId: this.instanceId,
      running: true,
    });
    this.broadcastState();
  }

  /**
   * Explicit stop: the streamer pressed stop, so `running` is persisted as false and boot
   * will not resume it.
   */
  async stop(): Promise<void> {
    await this.teardown();
    if (!this.wasTornDown) return;
    this.persistRunning(false);
    this.deps.broadcast({
      type: "lifecycle",
      goofInstanceId: this.instanceId,
      running: false,
    });
  }

  /**
   * Process shutdown: tear down in memory but leave `running` alone, so a deploy or reboot
   * resumes exactly what was live rather than looking like the streamer stopped everything.
   */
  async suspend(): Promise<void> {
    await this.teardown();
  }

  private async teardown(): Promise<void> {
    this.wasTornDown = false;
    if (!this.running) return;
    this.running = false;
    this.wasTornDown = true;

    try {
      this.cleanup?.();
    } catch (err) {
      this.log("error", `Cleanup threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.cleanup = null;

    this.chatTap?.();
    this.chatTap = null;

    this.handle?.dispose();
    this.handle = null;

    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    this.queuedState = false;

    this.durable.flush();
  }

  /** An `audio` control plays its assigned clip through the overlay even with no goof handler, so `handled: false` does not mean nothing happened. */
  dispatchControl(controlId: string, value: ControlValue): boolean {
    if (!this.handle) return false;
    const handled = this.handle.dispatchControl(controlId, value);

    const descriptor = this.controls.find((c) => c.id === controlId);
    if (descriptor?.kind === "audio" && typeof value === "string" && value !== "") {
      // The same dispatch both assigns a clip and fires it: the panel sends the clip URL to set it and again to play it.
      this.deps.broadcast({
        type: "audio",
        goofInstanceId: this.instanceId,
        url: value,
        controlId,
        id: randomUUID(),
      });
      return true;
    }

    return handled;
  }

  speechEnded(speechId: string): void {
    this.handle?.speechEnded(speechId);
  }

  /** Same as {@link speechEnded}, for a clip played through `goof.audio.play`. */
  audioEnded(clipId: string): void {
    this.handle?.audioEnded(clipId);
  }

  /** Goof state never auto-clears; `resetState()` is the only way back to the declared initial state. */
  async resetState(): Promise<void> {
    const wasRunning = this.running;
    await this.stop();

    this.durable.clearSnapshot();
    this.stateVersion = 0;
    this.data = structuredClone(this.deps.compiled.initialState);
    this.controls = this.deps.version.controlsManifest ?? [];
    this.pool = {};

    if (wasRunning) await this.start();
    else this.broadcastState();
  }

  snapshot(): GoofStateSnapshot {
    return {
      goofInstanceId: this.instanceId,
      version: this.stateVersion,
      updatedAt: new Date().toISOString(),
      data: this.data,
      controls: this.controls,
      pool: this.pool,
    };
  }

  /** A usage row keeps no foreign keys, so attribution carries all three ids — a bill must survive the goof it was for being deleted. */
  private attribution(): UsageAttribution {
    return {
      streamerId: this.deps.instance.streamerId,
      goofInstanceId: this.instanceId,
      goofDefinitionId: this.deps.definition.id,
    };
  }

  currentControlValues(): Record<string, ControlValue> {
    return this.controlValues;
  }

  currentVoiceBindings(): Record<string, VoiceBinding> {
    return this.voiceBindings;
  }

  /** Observed from actual `speak` calls, so the panel offers what the goof really uses. */
  currentRequestedVoices(): string[] {
    return [...this.requestedVoices];
  }

  /** Platform control: audio is the platform's, so voices are bound outside the goof. */
  setVoiceBindings(bindings: Record<string, VoiceBinding>): void {
    this.voiceBindings = bindings;
    this.durable.update({ voiceBindings: bindings });
  }

  takeCases(): GoofTestCase<unknown, PlatformId>[] {
    return this.takeSession.takeCases();
  }

  /** See {@link TakeSession.currentState}. */
  currentState(): unknown {
    return this.takeSession.currentState();
  }
  currentControls(): ControlDescriptor[] {
    return this.takeSession.currentControls();
  }
  currentPool(): Record<string, Viewer[]> {
    return this.takeSession.currentPool();
  }
  recentLogs(): { level: string; message: string }[] {
    return this.takeSession.recentLogs();
  }

  /** See {@link TakeSession.begin}. */
  beginTake(): void {
    this.takeSession.begin();
  }

  /**
   * See {@link TakeSession.end} — including the control values it hands back, which are put
   * back here so rehearsing a take cannot leave a streamer's real settings overwritten.
   */
  endTake(): void {
    const restored = this.takeSession.end();
    if (!restored) return;
    this.controlValues = restored;
    this.durable.update({ controlValues: restored });
    this.handle?.replaceControlValues(restored);
  }

  /**
   * See {@link TakeSession.settle} — including the policy this keeps: reaching the settle
   * cap gives up quietly here, where CI fails the case.
   */
  async settleTake(): Promise<void> {
    await this.takeSession.settle();
  }

  advanceClock(ms: number): void {
    this.takeSession.advanceClock(ms);
  }
  pinRandom(values: number[]): void {
    this.takeSession.pinRandom(values);
  }
  pinLlm(answers: (string | object)[]): void {
    this.takeSession.pinLlm(answers);
  }
  takeSpokenLines(): { text: string; as: string }[] {
    return this.takeSession.spokenLines();
  }
  takePlayedClips(): PlayedClip[] {
    return this.takeSession.playedClips();
  }
  takeAudioStops(): string[] {
    return this.takeSession.audioStops();
  }

  private log(level: LogLevel, message: string): void {
    this.logRing.push({ level, message });
    if (this.logRing.length > 50) this.logRing.shift();

    const line = `[goof ${this.deps.definition.name}/${this.instanceId}] ${message}`;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);

    this.deps.broadcast({
      type: "log",
      goofInstanceId: this.instanceId,
      level,
      message,
      at: new Date().toISOString(),
    });
  }

  private persistRunning(running: boolean): void {
    this.durable.update({ running });
  }

  /** Leading-edge throttle: the first push goes out at once, the rest collapse into one. */
  private queueStateBroadcast(): void {
    const interval = this.deps.broadcastIntervalMs ?? BROADCAST_INTERVAL_MS;

    if (this.broadcastTimer) {
      this.queuedState = true;
      return;
    }

    this.broadcastState();
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      if (this.queuedState) {
        this.queuedState = false;
        this.queueStateBroadcast();
      }
    }, interval);
    this.broadcastTimer.unref?.();
  }

  private broadcastState(): void {
    this.deps.broadcast({
      type: "state",
      goofInstanceId: this.instanceId,
      version: this.stateVersion,
      data: this.data,
    });
  }
}

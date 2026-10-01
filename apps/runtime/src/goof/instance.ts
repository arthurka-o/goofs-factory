import { randomUUID } from "node:crypto";
import type { Db, GoofDefinitionRow, GoofDefinitionVersionRow, GoofInstanceRow } from "@goofs/db";
import {
  createGoofContext,
  normalizeVoiceBindings,
  type GoofRuntimeHandle,
} from "@goofs/platform-primitives";
import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  LlmProvider,
} from "@goofs/llm";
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
import { recordUsage, type UsageAttribution } from "./usage";
import { tokenBudgetError } from "../limits";

/**
 * State pushes are coalesced to roughly frame rate. A goof publishing per chat message means
 * hundreds of WS pushes per second into an OBS Browser Source that is re-rendering on the
 * same machine encoding the video — our bottleneck would surface as *the streamer's* dropped
 * frames, and they would blame their encoder. Nobody can perceive more than this anyway, and
 * generated code will never think about it, so it cannot be the goof's job.
 */
const BROADCAST_INTERVAL_MS = 33;

export interface InstanceRuntimeDeps {
  db: Db;
  instance: GoofInstanceRow;
  definition: GoofDefinitionRow;
  version: GoofDefinitionVersionRow;
  compiled: CompiledBundle;
  chat: ChatSource;
  /**
   * The Twitch platform source behind `goof.twitch` — the per-instance router the manager
   * owns, wired to the simulated source in `test`/`dry` and the real one in `live`, on the
   * same axis as `chat`. Omitted for a context built without a manager (a bare test): every
   * `goof.twitch` call then degrades to a logged no-op.
   */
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

/**
 * One running goof instance. The unit is the *instance*, not the streamer: the first build
 * keyed everything by streamerId, which capped the product at one goof per streamer.
 *
 * Nothing in this file knows what any goof does. It starts one, feeds it a context, stores
 * whatever opaque blob it publishes, and stops it.
 */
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

  /**
   * Take playback. While `TakePlayer` runs one of this goof's `logic.test.ts` cases against
   * this instance, `now()` and `random()` come from here instead of the wall clock and
   * `Math.random`, so a case's `advance()`/`random()`/`llm()` drive the goof exactly as they
   * do in CI. `takeSpoken` collects lines for the case's `spoken()`. All cleared by
   * {@link endTake}.
   */
  private clockOffsetMs = 0;
  private pinnedDraws: number[] | null = null;
  private pinnedDrawIndex = 0;
  private pinnedLlm: (string | object)[] | null = null;
  private takeSpoken: { text: string; as: string }[] | null = null;
  private takePlayed: PlayedClip[] | null = null;
  private takeAudioStopped: string[] | null = null;
  /**
   * Work a case's own step kicked off — a control handler's promise, most often, which is how
   * `await goof.tts.speak(...)` inside it gets in here. `null` outside a take: the same hook
   * production always leaves unset (`GoofContextDeps.onPending`'s own doc), because tracking
   * every promise a goof ever starts would grow without bound on an instance that runs
   * forever. A take is not forever — it starts and ends — so this arms the same tracking for
   * exactly its length, and {@link settleTake} is what a live take's `press`/`say`/`advance`
   * wait on instead of guessing with a fixed pause.
   */
  private takePending: Promise<unknown>[] | null = null;
  /**
   * The instance's real control values, snapshotted the moment a take starts. A take replays
   * its case's own `press()` calls for real, and a case that assigns a valued control (a clip,
   * a label) as its own precondition — the worked example does exactly this for an `audio`
   * control — makes that assignment for real against the live instance. Restored by
   * {@link endTake} so rehearsing a take cannot leave a streamer's real settings overwritten by
   * whatever the case happened to press.
   */
  private takeControlValuesBefore: Record<string, ControlValue> | null = null;
  /** A short ring of the goof's own log lines, so a case's `logs()` has something to read. */
  private logRing: { level: string; message: string }[] = [];
  /** Broadcasts every message the goof sees to the panel's chat feed. */
  private chatTap: Unsubscribe | null = null;

  constructor(private readonly deps: InstanceRuntimeDeps) {
    this.instanceId = deps.instance.id;
    this.durable = new InstancePersistence(deps.db, deps.instance.id, deps.coalesceMs);

    const persisted = this.durable.loadSnapshot();
    this.stateVersion = persisted?.version ?? 0;
    // A fresh instance gets the goof's declared initial state; a restarted one gets its own
    // state back, which is what makes a mid-stream deploy recoverable rather than a repair.
    //
    // Cloned, because `initialState` is a module-level constant shared by every instance of
    // this definition. Nothing mutates it in place today, but the moment generated code does,
    // two streamers running the same library goof would be writing into one object.
    this.data = persisted ? persisted.data : structuredClone(deps.compiled.initialState);
    this.controls = persisted?.controls ?? deps.version.controlsManifest ?? [];
    this.pool = persisted?.pool ?? {};
    this.controlValues = deps.instance.controlValues ?? {};
    // Normalized on the way in, so a row written before bindings carried a vendor is read as
    // "the default vendor, this voice" — which is exactly what it meant when it was written.
    this.voiceBindings = normalizeVoiceBindings(
      deps.instance.voiceBindings,
      deps.ttsRegistry.default.name
    );
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * The pool commands this goof has registered, live from the running context.
   *
   * Read from the handle rather than from `this.pool`, and the difference matters: `this.pool`
   * is the *persisted* snapshot, which only gains a command once somebody has joined it. The
   * registry knows the command the moment `pool.create()` runs. Rehearsal needs the earlier
   * one — its whole job is to produce the first join, so waiting for one would deadlock.
   */
  poolCommands(): string[] {
    if (!this.handle) return [];
    return Object.keys(this.handle.currentPool());
  }

  async start(): Promise<void> {
    if (this.running) return;

    const handle = createGoofContext<Record<string, unknown>>({
      chat: this.deps.chat,
      twitch: this.deps.twitch,
      // Read off the compiled bundle rather than the version row: the row is where it is
      // stored for the platform to query, but the code about to run is the authority on what
      // it declared.
      capabilities: this.deps.compiled.capabilities,
      initialState: (this.data ?? {}) as Record<string, unknown>,
      controlValues: this.controlValues,
      restoredPool: this.pool,
      ttsRegistry: this.deps.ttsRegistry,
      llm: pinnableLlm(this.deps.llm, () => this.pinnedLlm),
      voiceBindings: () => this.voiceBindings,
      // Wall clock and real randomness, except while a take is playing — then a case's
      // advance()/random() move them, so the goof reacts to a rehearsal the way it does to
      // the same case in CI. Untouched (offset 0, no pinned draws) the rest of the time.
      now: () => Date.now() + this.clockOffsetMs,
      random: () => {
        const pinned = this.pinnedDraws;
        if (pinned && pinned.length > 0) {
          const value = pinned[this.pinnedDrawIndex % pinned.length];
          this.pinnedDrawIndex += 1;
          return value;
        }
        return Math.random();
      },
      storeAudio: this.deps.storeAudio,
      estimateSpeechDurationMs: this.deps.estimateSpeechDurationMs,
      onVoiceRequested: (alias) => this.requestedVoices.add(alias),

      // Closed-beta spend guard. Fires before every LLM call and every TTS synthesis from
      // generated code; throws on the streamer's daily cap. Surfaced to the goof through the
      // same `onLog` path that already turns LLM shape errors into recoverable failures —
      // generated code is not expected to catch quota errors, but a long-running loop is.
      onPreCall: () => {
        const err = tokenBudgetError(this.deps.db, this.attribution().streamerId);
        if (err) {
          this.log("error", err);
          throw new Error(err);
        }
      },

      // Every durable callback is now the same three steps in the same order — mirror into
      // memory, hand the change to the one writer, fan out if the change is visible. Where it
      // persists and how urgently is declared in `persistence.ts`, not decided again here.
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
        if (this.takeSpoken) this.takeSpoken.push({ text: speech.text, as: speech.speaker });
        this.deps.broadcast({
          type: "speech",
          goofInstanceId: this.instanceId,
          speaker: speech.speaker,
          audioUrl: speech.audioUrl,
          text: speech.text,
          speechId: speech.id,
        });
      },

      // The goof deciding to play a clip. Same pure fan-out as speech and as a press on an
      // audio control — the clip URL was resolved from the named control's value inside the
      // context, so nothing here knows or persists it.
      onAudio: (clip) => {
        if (this.takePlayed) {
          this.takePlayed.push({
            controlId: clip.controlId,
            ...(clip.gain === undefined ? {} : { gain: clip.gain }),
            ...(clip.loop ? { loop: true } : {}),
          });
        }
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
        if (this.takeAudioStopped) this.takeAudioStopped.push(controlId);
        this.deps.broadcast({ type: "audioStop", goofInstanceId: this.instanceId, controlId });
      },
      onLog: (level, message) => this.log(level, message),

      // Unset outside a take (`this.takePending` is `null` then), same as production always
      // leaves it — see the field's own doc. A handler's promise lands here already wrapped
      // and rejection-safe (`guard` in `@goofs/platform-primitives`'s context builder), so
      // pushing it is all `settleTake` needs to be able to wait on it.
      onPending: (work) => {
        if (this.takePending) this.takePending.push(work);
      },

      // Written straight through, and wrapped, for two different reasons.
      //
      // Straight through because a metered call is already rate-limited by the speech channel
      // budget — there is no chat-frequency burst here to coalesce away, and a billing row is
      // the one thing worth a synchronous write.
      //
      // Wrapped because of *where* this callback runs: inside `SpeechDirector.run`, before the
      // line is delivered and inside the try that reports synthesis failures. An exception
      // escaping here would drop the speech, and report the drop as "TTS failed" — a metering
      // fault silencing the stream and then lying about the cause. Usage we could not record
      // is worth a log line and nothing more.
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

    // A second subscription to the same filtered source the goof holds, so the panel's chat
    // feed shows exactly what the goof sees — real or simulated, filtered identically. The
    // goof's own subscription is separate and unaffected; this one only broadcasts.
    this.chatTap = this.deps.chat.onMessage((message) => {
      this.deps.broadcast({ type: "chat", goofInstanceId: this.instanceId, message });
    });

    // One compiled definition, called once per instance with a different context. The goof
    // gets its capabilities as an argument and holds no module state, so two instances of
    // the same definition share the code and share nothing else.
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

  /**
   * Returns false when the dispatch accomplished nothing, so a press on a stale control
   * surfaces as a no-op rather than being silently swallowed.
   *
   * **The `polled` half of that answer is decided one layer down**, in `ControlRegistry
   * .dispatch`, because that is the single path production and the test harness both take and
   * `test.press` returns whatever this returns. A generated test asserting on `handled` for a
   * pulled control would otherwise be told a working control is dead.
   *
   * An `audio` control is the exception that lives here rather than there: pressing it plays
   * its assigned clip through the overlay's audio path whether or not the goof has a handler.
   * That is the whole point of the kind — a soundboard is a goof with no logic — so the
   * platform emits the playback event here, after letting any handler react too. It needs
   * `deps.broadcast`, which the registry has no business holding. See {@link AudioControl}.
   */
  dispatchControl(controlId: string, value: ControlValue): boolean {
    if (!this.handle) return false;
    const handled = this.handle.dispatchControl(controlId, value);

    const descriptor = this.controls.find((c) => c.id === controlId);
    if (descriptor?.kind === "audio" && typeof value === "string" && value !== "") {
      // Assigning a clip and replaying it are the same dispatch: the panel sends the clip's
      // URL to set it, and sends it again to fire it. Either way the overlay plays it.
      //
      // `id` is generated here rather than left off: nothing on this path ever awaits the
      // clip, but the wire shape carries one id per dispatch regardless of source, and the
      // overlay's `audioEnded` report for an id nobody registered is already the ordinary
      // "unknown id" case `ClipDirector.audioEnded` tolerates — one shape, not two.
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

  /**
   * The overlay telling us a line stopped playing. Silently ignored when nothing is running:
   * a Browser Source can outlive the instance it was watching, and an end signal arriving
   * after a stop is ordinary rather than an error.
   */
  speechEnded(speechId: string): void {
    this.handle?.speechEnded(speechId);
  }

  /** Same as {@link speechEnded}, for a clip played through `goof.audio.play`. */
  audioEnded(clipId: string): void {
    this.handle?.audioEnded(clipId);
  }

  /**
   * Platform-level, so no generated code has to remember to provide it and every goof gets
   * it for free. Since nothing about a goof's state auto-clears, this is the only way back
   * to the declared initial state.
   */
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

  /**
   * Attribution for a metered call. Read off the rows rather than captured at construction
   * so it cannot drift, and carrying all three ids because a usage row keeps no foreign keys
   * — a bill has to survive the goof it was for being deleted.
   */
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

  flush(): void {
    this.durable.flush();
  }

  /* --- Take playback. Driven by TakePlayer; see docs/Rehearsal.md. ------------------- */

  /** This goof's `logic.test.ts` cases, in bundle order — the takes the panel can play. */
  takeCases(): GoofTestCase<unknown, PlatformId>[] {
    return this.deps.compiled.tests;
  }

  /** What a case's `test.state()` / `controls()` / `pool()` read while a take drives this. */
  currentState(): unknown {
    return this.data;
  }
  currentControls(): ControlDescriptor[] {
    return this.controls;
  }
  currentPool(): Record<string, Viewer[]> {
    return this.handle?.currentPool() ?? this.pool;
  }
  recentLogs(): { level: string; message: string }[] {
    return this.logRing.map((entry) => ({ ...entry }));
  }

  /** Arm take mode: start collecting spoken/played lines, clock and draws back to a base. */
  beginTake(): void {
    this.clockOffsetMs = 0;
    this.pinnedDraws = null;
    this.pinnedDrawIndex = 0;
    this.pinnedLlm = null;
    this.takeSpoken = [];
    this.takePlayed = [];
    this.takeAudioStopped = [];
    this.takePending = [];
    // Taken *after* `resetState()` has already run (the caller's order): that resets the
    // goof's own state but never touches control values, so this is still the streamer's real
    // settings, not whatever `initialState` says.
    this.takeControlValuesBefore = { ...this.controlValues };
  }

  /** Disarm it — back to the wall clock, real randomness, real model. */
  endTake(): void {
    this.clockOffsetMs = 0;
    this.pinnedDraws = null;
    this.pinnedLlm = null;
    this.takeSpoken = null;
    this.takePlayed = null;
    this.takeAudioStopped = null;
    this.takePending = null;

    if (this.takeControlValuesBefore) {
      const restored = this.takeControlValuesBefore;
      this.takeControlValuesBefore = null;
      // Same mirror-then-persist as a real change (`onControlValuesChange` above), plus — when
      // the goof is still running — pushing it into the live registry too, so the very next
      // `audio.play`/press resolves the restored value rather than whatever the take's own
      // script last wrote there.
      this.controlValues = restored;
      this.durable.update({ controlValues: restored });
      this.handle?.replaceControlValues(restored);
    }
  }

  /**
   * Waits for whatever a take's last step actually started — a control handler's promise,
   * chiefly, which is how a real `await goof.tts.speak(...)` inside it gets waited on here
   * instead of guessed at with a fixed pause. Draining is repeated because a settled promise's
   * continuation can register more work (`state.publish` after the `speak` that preceded it),
   * the same shape `runGoofTests`'s own `settle()` loops on in CI. A no-op outside a take.
   */
  async settleTake(): Promise<void> {
    if (!this.takePending) return;
    for (let round = 0; round < 50; round++) {
      const pending = this.takePending;
      if (!pending) return;
      const inflight = pending.splice(0);
      await Promise.all(inflight);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (inflight.length === 0 && pending.length === 0) return;
    }
  }

  advanceClock(ms: number): void {
    this.clockOffsetMs += ms;
  }
  pinRandom(values: number[]): void {
    this.pinnedDraws = [...values];
    this.pinnedDrawIndex = 0;
  }
  pinLlm(answers: (string | object)[]): void {
    this.pinnedLlm = [...answers];
  }
  takeSpokenLines(): { text: string; as: string }[] {
    return this.takeSpoken ? this.takeSpoken.map((line) => ({ ...line })) : [];
  }
  takePlayedClips(): PlayedClip[] {
    return this.takePlayed ? this.takePlayed.map((clip) => ({ ...clip })) : [];
  }
  takeAudioStops(): string[] {
    return this.takeAudioStopped ? [...this.takeAudioStopped] : [];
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

/**
 * `base`, except that while `getPinned()` returns a non-empty queue the goof's model calls are
 * answered from it — a string for `generateText`, an object (parsed against the goof's own
 * schema) for `generateObject`. This is how a take's `test.llm([...])` reaches the live goof;
 * outside a take the queue is null and every call goes straight through. Mirrors the test
 * harness's `stubLlm`, but falls back to the real provider rather than the fixture.
 */
function pinnableLlm(
  base: LlmProvider,
  getPinned: () => (string | object)[] | null
): LlmProvider {
  return {
    name: base.name,
    real: base.real,
    model: base.model,

    async generateText(opts: GenerateTextOptions) {
      const queue = getPinned();
      const next = queue?.[0];
      if (typeof next === "string") {
        queue!.shift();
        return {
          text: next,
          usage: { provider: "take", model: "take", inputTokens: 0, outputTokens: 0 },
        };
      }
      return base.generateText(opts);
    },

    async generateObject<T>(opts: GenerateObjectOptions<T>) {
      const queue = getPinned();
      const next = queue?.[0];
      if (next !== undefined && typeof next !== "string") {
        const parsed = opts.schema.safeParse(next);
        if (!parsed.success) {
          throw new Error(
            `Take pinned an llm answer that does not fit the shape the goof asked for`
          );
        }
        queue!.shift();
        return {
          object: parsed.data,
          usage: { provider: "take", model: "take", inputTokens: 0, outputTokens: 0 },
        };
      }
      return base.generateObject(opts);
    },
  };
}

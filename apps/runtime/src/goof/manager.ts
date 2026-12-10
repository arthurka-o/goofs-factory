import { eq } from "drizzle-orm";
import {
  goofDefinitions,
  goofInstances,
  type Db,
  type GoofDefinitionRow,
  type GoofDefinitionVersionRow,
  type GoofInstanceRow,
} from "@goofs/db";
import { SDK_VERSION, type ChatSource, type TwitchSource } from "@goofs/goof-sdk";
import type { LlmProvider } from "@goofs/llm";
import type { SynthesisResult, TtsRegistry } from "@goofs/tts";
import { TwitchSourceRouter, type SimulatedTwitchSource } from "@goofs/twitch";
import type { ChatMode, InstanceSnapshot, PanelMode, RuntimeEvent } from "@goofs/types";
import { ChatSourceRouter } from "../chat/router";
import { FilteredChatSource, resolveChatFilter } from "../chat/filter";
import type { SimulatedChatSource } from "../chat/simulated";
import type { TwitchSources } from "../platform/twitch";
import { pruneControlValues } from "./control-values";
import { compileBundle, type CompiledBundle } from "./loader";
import { GoofInstanceRuntime } from "./instance";
import { stateCompatibleWith, versionRow } from "./library";
import { rehearsalState, requireDryChat, type RehearsalSource } from "./rehearsal";
import { disposeAllRouters, disposeInstanceRouters, type RouterMaps } from "./routers";
import { instanceSnapshot } from "./snapshot";
import { TakePlayer } from "./take-player";
import { usageTotals } from "./usage";

export interface GoofManagerDeps {
  db: Db;
  simulated: SimulatedChatSource;
  /** Two instances of one streamer share the same Twitch sockets; two different streamers never share. */
  twitchSources: TwitchSources;

  /**
   * The Twitch *platform* simulated source — the dry-mode twin of the platform source, used
   * while a take drives a runtime. Always live, never streamer-scoped.
   */
  simulatedTwitch: SimulatedTwitchSource;
  broadcast: (event: RuntimeEvent) => void;
  cacheRoot: string;
  /** Resolved once at boot from config. Nothing above this line names a vendor. */
  ttsRegistry: TtsRegistry;
  llm: LlmProvider;

  /** Test seams. Production leaves these unset. */
  coalesceMs?: number;
  broadcastIntervalMs?: number;
  storeAudio?: (result: SynthesisResult) => Promise<string>;
  estimateSpeechDurationMs?: (text: string) => number;
  /** Take-playback pacing, so a suite can exercise the real path without the wait. */
  takeBeatMs?: number;
}

export class GoofManager {
  private runtimes = new Map<string, GoofInstanceRuntime>();
  /** One chat router per loaded instance, wired to the source its `chatMode` names. */
  private routers = new Map<string, ChatSourceRouter>();
  /** The same, one namespace over: one Twitch platform router per loaded instance. */
  private twitchRouters = new Map<string, TwitchSourceRouter>();
  /** One compiled module per bundle hash, shared by every instance running that code. */
  private compiled = new Map<string, CompiledBundle>();
  /** One take at a time, process-wide — see the class comment on `TakePlayer`. */
  private readonly takePlayer: TakePlayer;
  /**
   * The rehearsal's own state, stitched together for `rehearsal.ts`: the take in flight
   * belongs to the take player, the filler to the simulated cast.
   */
  private readonly rehearsalSource: RehearsalSource;

  constructor(private readonly deps: GoofManagerDeps) {
    this.takePlayer = new TakePlayer(
      deps.simulated,
      deps.simulatedTwitch,
      deps.takeBeatMs === undefined
        ? {}
        : { stepBeatMs: deps.takeBeatMs, spokenBeatMs: deps.takeBeatMs }
    );
    this.rehearsalSource = {
      playing: () => this.takePlayer.playing(),
      isFilling: () => this.deps.simulated.isFilling(),
    };
  }

  async load(instanceId: string): Promise<GoofInstanceRuntime> {
    const existing = this.runtimes.get(instanceId);
    if (existing) return existing;

    const { instance, definition, version } = this.readRows(instanceId);

    if (version.sdkVersion !== SDK_VERSION) {
      // Flagged on load rather than left to fail in an interesting way mid-stream.
      console.warn(
        `[goof ${definition.name}] built against SDK ${version.sdkVersion}, runtime is ${SDK_VERSION} — needs regeneration`
      );
    }

    const compiled = await this.compile(version);

    const chatMode = (instance.chatMode as ChatMode) ?? "live";
    const router = new ChatSourceRouter(
      this.sourceFor(instance.streamerId, chatMode),
      chatMode
    );
    this.routers.set(instanceId, router);

    // The Twitch platform router, on the same axis. A goof that did not pick Twitch simply
    // never touches `goof.twitch`, so wiring one for every instance costs nothing.
    const twitchRouter = new TwitchSourceRouter(
      this.twitchSourceFor(instance.streamerId, chatMode)
    );
    this.twitchRouters.set(instanceId, twitchRouter);

    const runtime = new GoofInstanceRuntime({
      db: this.deps.db,
      instance,
      definition,
      compiled,
      chat: new FilteredChatSource(router, resolveChatFilter(instanceId)),
      twitch: twitchRouter,
      broadcast: this.deps.broadcast,
      ttsRegistry: this.deps.ttsRegistry,
      llm: this.deps.llm,
      coalesceMs: this.deps.coalesceMs,
      broadcastIntervalMs: this.deps.broadcastIntervalMs,
      storeAudio: this.deps.storeAudio,
      estimateSpeechDurationMs: this.deps.estimateSpeechDurationMs,
    });

    this.runtimes.set(instanceId, runtime);
    return runtime;
  }

  /** The compiled bundle for a version, compiled once per bundle hash and shared by every instance running that code. */
  private async compile(version: GoofDefinitionVersionRow): Promise<CompiledBundle> {
    const cached = this.compiled.get(version.bundleHash);
    if (cached) return cached;
    const compiled = await compileBundle(version.files, { cacheRoot: this.deps.cacheRoot });
    this.compiled.set(version.bundleHash, compiled);
    return compiled;
  }

  /** Read fresh every call: `load` hands back its cached runtime, so modes set later would not show in a snapshot. */
  private readRows(instanceId: string): {
    instance: GoofInstanceRow;
    definition: GoofDefinitionRow;
    version: GoofDefinitionVersionRow;
  } {
    const [instance] = this.deps.db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.id, instanceId))
      .limit(1)
      .all();
    if (!instance) throw new Error(`No goof instance ${instanceId}`);

    const [definition] = this.deps.db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, instance.goofDefinitionId))
      .limit(1)
      .all();
    if (!definition) throw new Error(`No goof definition ${instance.goofDefinitionId}`);

    const version = versionRow(
      this.deps.db,
      instance.goofDefinitionId,
      instance.pinnedVersion
    );
    if (!version) {
      throw new Error(
        `Instance ${instanceId} pins version ${instance.pinnedVersion} of ${definition.name}, which does not exist`
      );
    }

    return { instance, definition, version };
  }

  private sourceFor(streamerId: string, chatMode: ChatMode): ChatSource {
    return chatMode === "live"
      ? this.deps.twitchSources.chatFor(streamerId)
      : this.deps.simulated;
  }

  private twitchSourceFor(streamerId: string, chatMode: ChatMode): TwitchSource {
    return chatMode === "live"
      ? this.deps.twitchSources.platformFor(streamerId)
      : this.deps.simulatedTwitch;
  }

  /** Switching to `live` connects the per-streamer sources and lets chat-source failures propagate to the caller. */
  private async applyChatMode(instanceId: string, chatMode: ChatMode): Promise<void> {
    const instance = this.streamerIdFor(instanceId);
    if (!instance) throw new Error(`No goof instance ${instanceId}`);

    this.routers.get(instanceId)?.setActive(this.sourceFor(instance.streamerId, chatMode), chatMode);
    this.twitchRouters
      .get(instanceId)
      ?.setActive(this.twitchSourceFor(instance.streamerId, chatMode));
    if (chatMode === "live") {
      await this.deps.twitchSources.connectChat(instance.streamerId);
      // Best-effort: a goof reading chat must not be blocked by the stream-events connection.
      // A `twitch:*` goof with this down just reads no events / a null count until it returns.
      try {
        await this.deps.twitchSources.connectPlatform(instance.streamerId);
      } catch (err) {
        console.error(`[runtime] could not connect Twitch platform source:`, err);
      }
    }
  }

  /** The `streamerId` for `instanceId`, from the row. Cheaper than a full `load()` here. */
  private streamerIdFor(instanceId: string): { streamerId: string } | undefined {
    return this.deps.db
      .select({ streamerId: goofInstances.streamerId })
      .from(goofInstances)
      .where(eq(goofInstances.id, instanceId))
      .limit(1)
      .get();
  }

  /** The two router maps, as the teardown helpers want them. */
  private get routerMaps(): RouterMaps {
    return { routers: this.routers, twitchRouters: this.twitchRouters };
  }

  /** The chat-source sub-switch, valid while an instance's panel is in `test`. */
  async setInstanceChatMode(instanceId: string, chatMode: ChatMode): Promise<void> {
    this.deps.db
      .update(goofInstances)
      .set({ chatMode })
      .where(eq(goofInstances.id, instanceId))
      .run();
    await this.applyChatMode(instanceId, chatMode);
  }

  /**
   * The primary Live/Test switch. `live` pins the chat source to the real platform; `test`
   * drops it back to the simulated cast — the sub-switch can raise it again from inside test.
   */
  async setInstancePanelMode(instanceId: string, panelMode: PanelMode): Promise<void> {
    const chatMode: ChatMode = panelMode === "live" ? "live" : "dry";
    this.deps.db
      .update(goofInstances)
      .set({ panelMode, chatMode })
      .where(eq(goofInstances.id, instanceId))
      .run();
    await this.applyChatMode(instanceId, chatMode);
  }

  /** Called at boot. Resumes exactly what was live when the process went away. */
  async bootRunning(): Promise<void> {
    const rows = this.deps.db
      .select({ id: goofInstances.id, streamerId: goofInstances.streamerId, chatMode: goofInstances.chatMode })
      .from(goofInstances)
      .where(eq(goofInstances.running, true))
      .all();

    // Reconnect failures are isolated per streamer: one streamer's failed connection must not block others from resuming.
    const liveStreamers = new Set(rows.filter((row) => row.chatMode === "live").map((row) => row.streamerId));
    for (const streamerId of liveStreamers) {
      try {
        await this.deps.twitchSources.connectChat(streamerId);
      } catch (err) {
        console.error(`[runtime] could not reconnect live chat on boot for ${streamerId}:`, err);
      }
      try {
        await this.deps.twitchSources.connectPlatform(streamerId);
      } catch (err) {
        console.error(`[runtime] could not reconnect Twitch platform source on boot for ${streamerId}:`, err);
      }
    }

    for (const row of rows) {
      try {
        const runtime = await this.load(row.id);
        await runtime.start();
        console.log(`[runtime] resumed goof instance ${row.id}`);
      } catch (err) {
        // One broken goof must not stop the others from coming back up.
        console.error(`[runtime] failed to resume goof instance ${row.id}:`, err);
      }
    }
  }

  get(instanceId: string): GoofInstanceRuntime | undefined {
    return this.runtimes.get(instanceId);
  }

  /* Returns once the take has started; it keeps running in the background and ends with a `take`/`done` event. */
  async playTake(instanceId: string, index: number, mode: "auto" | "step"): Promise<void> {
    if (this.takePlayer.isPlaying()) await this.takePlayer.stop();

    const runtime = await this.load(instanceId);
    requireDryChat(this.routers.get(instanceId)?.mode());
    if (runtime.takeCases()[index] === undefined) {
      throw new Error(`This goof has no take at index ${index}`);
    }
    if (!runtime.isRunning()) await runtime.start();

    void this.takePlayer
      .play(runtime, index, { mode, emit: this.deps.broadcast })
      .catch((err) => console.error(`[take] ${instanceId} failed:`, err));
  }

  async stopTake(): Promise<void> {
    await this.takePlayer.stop();
  }

  takeStep(): void {
    this.takePlayer.next();
  }

  setFiller(on: boolean): void {
    if (on) this.deps.simulated.startFiller();
    else this.deps.simulated.stopFiller();
  }

  async startInstance(instanceId: string): Promise<void> {
    const runtime = await this.load(instanceId);
    await runtime.start();
  }

  async stopInstance(instanceId: string): Promise<void> {
    const runtime = this.runtimes.get(instanceId);
    if (runtime) await runtime.stop();
  }

  /** Stop before evicting: a still-running runtime would write a `goof_state_snapshots` row back after the cascade delete. */
  async forget(instanceId: string): Promise<void> {
    const runtime = this.runtimes.get(instanceId);
    if (runtime) {
      await runtime.stop();
      this.runtimes.delete(instanceId);
    }
    disposeInstanceRouters(instanceId, this.routerMaps);
  }

  /** Repin must tear down and evict the loaded runtime: `initialState` and the control declaration are captured at construction. */
  async repin(
    instanceId: string,
    target: { definitionId?: string; version: number; resetState: boolean }
  ): Promise<void> {
    const [instance] = this.deps.db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.id, instanceId))
      .limit(1)
      .all();
    if (!instance) throw new Error(`No goof instance ${instanceId}`);

    const newDefinitionId = target.definitionId ?? instance.goofDefinitionId;
    if (
      newDefinitionId === instance.goofDefinitionId &&
      instance.pinnedVersion === target.version
    ) {
      return; // Already there.
    }

    const oldVersion = versionRow(
      this.deps.db,
      instance.goofDefinitionId,
      instance.pinnedVersion
    );
    const newVersion = versionRow(this.deps.db, newDefinitionId, target.version);
    if (!newVersion) {
      throw new Error(`No version ${target.version} of definition ${newDefinitionId}`);
    }

    // The declarations come from the compiled code, not from the version row: the code about to run is the authority on what it declares.
    const previous = oldVersion ? (await this.compile(oldVersion)).controls : [];
    const next = (await this.compile(newVersion)).controls;
    const { values, dropped } = pruneControlValues(instance.controlValues, previous, next);
    if (dropped.length > 0) {
      console.log(`[repin] ${instanceId}: dropping values for removed controls: ${dropped.join(", ")}`);
    }

    const runtime = this.runtimes.get(instanceId);
    const wasRunning = runtime?.isRunning() ?? instance.running;
    if (runtime) {
      await runtime.suspend(); // Tear down in memory; `running` in the row is untouched.
      this.runtimes.delete(instanceId);
    }
    // The rebuilt instance gets a fresh router from `load()`; drop the old one's subscription.
    disposeInstanceRouters(instanceId, this.routerMaps);

    this.deps.db
      .update(goofInstances)
      .set({
        goofDefinitionId: newDefinitionId,
        pinnedVersion: target.version,
        controlValues: values,
      })
      .where(eq(goofInstances.id, instanceId))
      .run();

    const rebuilt = await this.load(instanceId);
    if (target.resetState) await rebuilt.resetState();
    if (wasRunning) await rebuilt.start();

    if (!target.resetState && !wasRunning) {
      this.deps.broadcast({ type: "lifecycle", goofInstanceId: instanceId, running: false });
    }
  }

  /** Uses `stateCompatibleWith`'s rule, the one `listVersions` renders the panel from, so panel and route cannot disagree. */
  stateCompatible(instanceId: string, definitionId: string, version: number): boolean {
    const [instance] = this.deps.db
      .select({
        goofDefinitionId: goofInstances.goofDefinitionId,
        pinnedVersion: goofInstances.pinnedVersion,
      })
      .from(goofInstances)
      .where(eq(goofInstances.id, instanceId))
      .limit(1)
      .all();
    if (!instance) return false;
    const current = versionRow(
      this.deps.db,
      instance.goofDefinitionId,
      instance.pinnedVersion
    );
    const next = versionRow(this.deps.db, definitionId, version);
    return stateCompatibleWith(current, next);
  }

  async snapshot(instanceId: string): Promise<InstanceSnapshot> {
    const runtime = await this.load(instanceId);

    // Re-read the rows instead of reusing `load`'s: the instance row's modes change under a loaded runtime, so the snapshot would be stale.
    const { instance, definition, version } = this.readRows(instanceId);

    return instanceSnapshot({
      runtime,
      instance,
      definition,
      version,
      routerChatMode: this.routers.get(instanceId)?.mode(),
      hasView: this.viewChunkPath(version.bundleHash) !== null,
      tts: this.deps.ttsRegistry,
      rehearsal: rehearsalState(runtime, this.rehearsalSource),
      // Read spend from the table: an in-memory tally silently resets to zero on every restart or deploy.
      usage: usageTotals(this.deps.db, instanceId),
    });
  }

  viewChunkPath(bundleHash: string): string | null {
    return this.compiled.get(bundleHash)?.viewChunkPath ?? null;
  }

  /**
   * Suspend rather than stop: a deploy or reboot must not look like the streamer stopping
   * every goof, or boot would come back up with nothing running.
   */
  async shutdown(): Promise<void> {
    for (const runtime of this.runtimes.values()) {
      await runtime.suspend();
    }
    disposeAllRouters(this.routerMaps);
    this.runtimes.clear();
    this.compiled.clear();
  }
}

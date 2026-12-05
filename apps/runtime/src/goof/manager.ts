import { and, eq } from "drizzle-orm";
import {
  goofDefinitionVersions,
  goofDefinitions,
  goofInstances,
  type Db,
} from "@goofs/db";
import { SDK_VERSION, type ChatSource, type TwitchSource } from "@goofs/goof-sdk";
import type { LlmProvider } from "@goofs/llm";
import type { SynthesisResult, TtsRegistry } from "@goofs/tts";
import { TwitchSourceRouter, type SimulatedTwitchSource } from "@goofs/twitch";
import type { ChatMode, InstanceSnapshot, PanelMode, RuntimeEvent } from "@goofs/types";
import { ChatSourceRouter } from "../chatSource/router";
import { FilteredChatSource, resolveChatFilter } from "../chatSource/filter";
import type { SimulatedChatSource } from "../chatSource/simulated";
import type { TwitchSources } from "../twitch/registry";
import { asDescriptors, pruneControlValues } from "./controlValues";
import { compileBundle, type CompiledBundle } from "./loader";
import { GoofInstanceRuntime } from "./instance";
import { stateCompatibleWith } from "./library";
import { TakePlayer } from "./takePlayer";
import { usageTotals } from "./usage";

export interface GoofManagerDeps {
  db: Db;
  /**
   * The simulated chat source — always live, never streamer-scoped. Each instance's router is
   * wired to it when its persisted `chatMode` is `dry`.
   *
   * The manager *does* drive the simulated source directly — a take replays a `logic.test.ts`
   * case against a live instance, which the manager owns, and reaches the source through
   * `inject`; filler is a plain on/off. It never drives the real Twitch source beyond going
   * `live`, which the registry owns.
   */
  simulated: SimulatedChatSource;
  /**
   * Per-streamer Twitch wiring. The manager asks the registry for the chat/platform source
   * belonging to an instance's `streamerId`; the registry lazily constructs an auth session +
   * sources on first use and reuses them on later requests, so two instances of one streamer
   * share sockets and two streamers do not.
   */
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

/**
 * Owns every goof instance on this process.
 *
 * The instance lifecycle is a persisted property, not a fact about process uptime: boot
 * starts everything marked running, so "the runtime restarted mid-stream" is a recoverable
 * event rather than a manual repair.
 */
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

  constructor(private readonly deps: GoofManagerDeps) {
    this.takePlayer = new TakePlayer(
      deps.simulated,
      deps.simulatedTwitch,
      deps.takeBeatMs === undefined
        ? {}
        : { stepBeatMs: deps.takeBeatMs, spokenBeatMs: deps.takeBeatMs }
    );
  }

  async load(instanceId: string): Promise<GoofInstanceRuntime> {
    const existing = this.runtimes.get(instanceId);
    if (existing) return existing;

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

    const [version] = this.deps.db
      .select()
      .from(goofDefinitionVersions)
      .where(
        and(
          eq(goofDefinitionVersions.definitionId, instance.goofDefinitionId),
          eq(goofDefinitionVersions.version, instance.pinnedVersion)
        )
      )
      .limit(1)
      .all();
    if (!version) {
      throw new Error(
        `Instance ${instanceId} pins version ${instance.pinnedVersion} of ${definition.name}, which does not exist`
      );
    }

    if (version.sdkVersion !== SDK_VERSION) {
      // Flagged on load rather than left to fail in an interesting way mid-stream.
      console.warn(
        `[goof ${definition.name}] built against SDK ${version.sdkVersion}, runtime is ${SDK_VERSION} — needs regeneration`
      );
    }

    let compiled = this.compiled.get(version.bundleHash);
    if (!compiled) {
      compiled = await compileBundle(version.files, { cacheRoot: this.deps.cacheRoot });
      this.compiled.set(version.bundleHash, compiled);
    }

    // One router per instance, wired to the source its persisted `chatMode` names. The goof
    // holds the filtered wrapper around it for its whole run; `setInstanceChatMode` swaps what
    // the router points at without the goof noticing.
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
      version,
      compiled,
      // Every instance reads chat through its own filter, so filtering is structural rather
      // than something each goof — or each future chat provider — has to remember. It passes
      // everything through today; see `chatSource/filter.ts`.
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

  /**
   * Re-wire one instance's router to the source `chatMode` names, mid-run and without a
   * restart, then persist it. Switching to `live` connects the **per-streamer** sources —
   * the registry memoizes them, so this is a no-op when the streamer is already connected —
   * and lets a chat-source failure propagate, so a streamer going live either gets chat or
   * hears why.
   */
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

    // One socket per streamer, not per process. A failure on one (no stream up, no credentials)
    // must not stop others from resuming — a live-mode goof with the connection down just reads
    // no chat until it returns.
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

  /**
   * Every pool command registered across the running instances that are **on simulated chat**,
   * deduped — this is what the cast opts into.
   *
   * A union rather than a per-instance lookup, because every goof on one chat source hears all
   * of it: the cast has to fan out the same way or it would be rehearsing a shape the real
   * channel does not have. Instances on `live` chat are excluded — the cast cannot reach them,
   * and a real viewer's join is the only thing that should fill a live pool.
   */
  poolCommands(): string[] {
    const commands = new Set<string>();
    for (const [instanceId, runtime] of this.runtimes) {
      if (this.routers.get(instanceId)?.mode() === "live") continue;
      for (const command of runtime.poolCommands()) commands.add(command);
    }
    return [...commands];
  }

  /* --- Rehearsal: takes and filler. ------------------------------------------------ */

  private rehearsalState(runtime: GoofInstanceRuntime): InstanceSnapshot["rehearsal"] {
    const playing = this.takePlayer.playing();
    return {
      filler: this.deps.simulated.isFilling(),
      takes: runtime.takeCases().map((testCase, index) => ({
        index,
        name: testCase.name,
        // How many `test.beat(...)` markers the case has — the panel uses it to tell a
        // watchable take (a headline the streamer plays) from a lean edge-case check. Source
        // scan, the same heuristic `takePlayer.ts` uses for pacing.
        beats: [...String(testCase.run).matchAll(/\.beat\s*\(/g)].length,
        ...(typeof testCase.demonstrates === "number"
          ? { demonstrates: testCase.demonstrates }
          : {}),
      })),
      playing:
        playing && playing.instanceId === runtime.instanceId
          ? { index: playing.index, name: playing.name, mode: playing.mode }
          : null,
    };
  }

  /**
   * Reset the instance and replay one of its `logic.test.ts` cases against it, streaming
   * progress over the socket. Returns once the take has *started* — it runs on after that and
   * ends by a `take`/`done` event, so a `step`-mode take does not hang the request.
   */
  async playTake(instanceId: string, index: number, mode: "auto" | "step"): Promise<void> {
    if (this.takePlayer.isPlaying()) await this.takePlayer.stop();

    const runtime = await this.load(instanceId);
    if (this.routers.get(instanceId)?.mode() !== "dry") {
      throw new Error("Switch this goof's chat source to Simulated to play a take.");
    }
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

  /**
   * Tears an instance's runtime out of memory ahead of its row being deleted: stop it (which
   * flushes state, persists `running = false`, and tells the overlay to disconnect), then
   * evict it so nothing writes a `goof_state_snapshots` row back after the cascade. A no-op
   * for an instance that was never loaded.
   */
  async forget(instanceId: string): Promise<void> {
    const runtime = this.runtimes.get(instanceId);
    if (runtime) {
      await runtime.stop();
      this.runtimes.delete(instanceId);
    }
    this.routers.get(instanceId)?.dispose();
    this.routers.delete(instanceId);
    this.twitchRouters.get(instanceId)?.dispose();
    this.twitchRouters.delete(instanceId);
  }

  /**
   * Repins an instance to a different version — a step-13 promote or rollback, a library
   * "update available", or the second half of a fork (repin to `<new private def>@1`).
   *
   * `definitionId` moves too for a fork; it is the same definition for a promote or rollback.
   * The instance must be **rebuilt** against the new version before anything else — its
   * `initialState` and `controlsManifest` are captured at construction — so the loaded runtime
   * is torn down (leaving `running` alone) and evicted, the row is updated, and `load` builds a
   * fresh one.
   *
   * `resetState` is the caller's decision, made on whether `state.ts` changed: the opaque state
   * blob a goof published against the old code may be the wrong shape for the new one. When
   * true, the fresh runtime's `resetState()` drops it back to the new `initialState`; when
   * false, the blob is carried across untouched (safe iff the shape did not change).
   */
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

    const oldVersion = this.versionRow(instance.goofDefinitionId, instance.pinnedVersion);
    const newVersion = this.versionRow(newDefinitionId, target.version);
    if (!newVersion) {
      throw new Error(`No version ${target.version} of definition ${newDefinitionId}`);
    }

    const { values, dropped } = pruneControlValues(
      instance.controlValues,
      asDescriptors(oldVersion?.controlsManifest),
      asDescriptors(newVersion.controlsManifest)
    );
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
    this.routers.get(instanceId)?.dispose();
    this.routers.delete(instanceId);
    this.twitchRouters.get(instanceId)?.dispose();
    this.twitchRouters.delete(instanceId);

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

    // Nudge the panel and overlay to refetch: their version label and control manifest have
    // both moved. `resetState`/`start` above already broadcast one when they ran; this covers
    // the quiet case (not running, no reset).
    if (!target.resetState && !wasRunning) {
      this.deps.broadcast({ type: "lifecycle", goofInstanceId: instanceId, running: false });
    }
  }

  private versionRow(definitionId: string, version: number) {
    const [row] = this.deps.db
      .select()
      .from(goofDefinitionVersions)
      .where(
        and(
          eq(goofDefinitionVersions.definitionId, definitionId),
          eq(goofDefinitionVersions.version, version)
        )
      )
      .limit(1)
      .all();
    return row;
  }

  /**
   * Whether switching `instanceId` to `version` of `definitionId` can keep the goof's live
   * state. The Versions panel shows this so a rollback that will wipe the board says so first.
   *
   * The rule is {@link stateCompatibleWith}'s — the same one `listVersions` renders the panel
   * from, so the panel and this route cannot tell the streamer two different things about the
   * same switch.
   */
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
    const current = this.versionRow(instance.goofDefinitionId, instance.pinnedVersion);
    const next = this.versionRow(definitionId, version);
    return stateCompatibleWith(current, next);
  }

  async snapshot(instanceId: string): Promise<InstanceSnapshot> {
    const runtime = await this.load(instanceId);

    const [instance] = this.deps.db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.id, instanceId))
      .limit(1)
      .all();
    const [definition] = this.deps.db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, instance!.goofDefinitionId))
      .limit(1)
      .all();
    const [version] = this.deps.db
      .select()
      .from(goofDefinitionVersions)
      .where(
        and(
          eq(goofDefinitionVersions.definitionId, instance!.goofDefinitionId),
          eq(goofDefinitionVersions.version, instance!.pinnedVersion)
        )
      )
      .limit(1)
      .all();

    return {
      instance: {
        id: instance!.id,
        streamerId: instance!.streamerId,
        goofDefinitionId: instance!.goofDefinitionId,
        pinnedVersion: instance!.pinnedVersion,
        running: runtime.isRunning(),
        controlValues: runtime.currentControlValues(),
        voiceBindings: runtime.currentVoiceBindings(),
        overlayToken: instance!.overlayToken,
      },
      definition: {
        id: definition!.id,
        name: definition!.name,
        description: definition!.description,
        kind: definition!.kind,
        origin: definition!.origin,
        authorStreamerId: definition!.authorStreamerId,
        visibility: definition!.visibility,
        platforms: definition!.platforms,
      },
      state: runtime.snapshot(),
      running: runtime.isRunning(),
      // Both per instance now. The router is the live truth once loaded; the row is what it
      // was built from and they only differ for the row's own blink during a mode change.
      panelMode: (instance!.panelMode as InstanceSnapshot["panelMode"]) ?? "live",
      chatMode:
        this.routers.get(instanceId)?.mode() ??
        (instance!.chatMode as InstanceSnapshot["chatMode"]) ??
        "live",
      bundleHash: version!.bundleHash,
      hasView: this.viewChunkPath(version!.bundleHash) !== null,
      // Every vendor a voice may be bound to, so the panel can offer the choice, plus the
      // one an unbound voice falls back to — which is what "will speech work at all" means.
      tts: {
        providers: this.deps.ttsRegistry.available.map((p) => ({
          name: p.name,
          audible: p.audible,
          defaultVoiceId: p.defaultVoiceId,
        })),
        defaultProvider: this.deps.ttsRegistry.default.name,
        configured: this.deps.ttsRegistry.default.audible,
      },
      requestedVoices: runtime.currentRequestedVoices(),
      rehearsal: this.rehearsalState(runtime),
      // Read from the table rather than from a counter on the runtime object: spend is the
      // one thing that must survive a restart *and* be correct after one, and an in-memory
      // tally would silently reset to zero every deploy.
      usage: usageTotals(this.deps.db, instanceId),
    };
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
    for (const router of this.routers.values()) router.dispose();
    this.routers.clear();
    for (const router of this.twitchRouters.values()) router.dispose();
    this.twitchRouters.clear();
    this.runtimes.clear();
    this.compiled.clear();
  }
}

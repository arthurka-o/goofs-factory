import { and, eq } from "drizzle-orm";
import {
  goofDefinitionVersions,
  goofDefinitions,
  goofInstances,
  type Db,
} from "@goofs/db";
import { BUNDLE_STATE, SDK_VERSION, type ChatSource } from "@goofs/goof-sdk";
import type { LlmProvider } from "@goofs/llm";
import type { SynthesisResult, TtsRegistry } from "@goofs/tts";
import type { ChatMode, InstanceSnapshot, RuntimeEvent } from "@goofs/types";
import { FilteredChatSource, resolveChatFilter } from "../chatSource/filter";
import { asDescriptors, pruneControlValues } from "./controlValues";
import { compileBundle, type CompiledBundle } from "./loader";
import { GoofInstanceRuntime } from "./instance";
import { usageTotals } from "./usage";

export interface GoofManagerDeps {
  db: Db;
  chat: ChatSource;
  broadcast: (event: RuntimeEvent) => void;
  cacheRoot: string;
  /** Resolved once at boot from config. Nothing above this line names a vendor. */
  ttsRegistry: TtsRegistry;
  llm: LlmProvider;
  /** Read at snapshot time; the router owns the actual mode, this just reports it. */
  chatMode: () => ChatMode;
  /**
   * Read at snapshot time, exactly like `chatMode`, and for the same reason: the rehearsal
   * source owns this state and the manager only reports it. Passed as a thunk rather than
   * taking the source itself, so the manager never gains a way to *drive* rehearsal — that
   * belongs to the platform-action channel, not to the thing that runs goofs.
   */
  rehearsal: () => InstanceSnapshot["rehearsal"];

  /** Test seams. Production leaves these unset. */
  coalesceMs?: number;
  broadcastIntervalMs?: number;
  storeAudio?: (result: SynthesisResult) => Promise<string>;
  estimateSpeechDurationMs?: (text: string) => number;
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
  /** One compiled module per bundle hash, shared by every instance running that code. */
  private compiled = new Map<string, CompiledBundle>();

  constructor(private readonly deps: GoofManagerDeps) {}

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

    const runtime = new GoofInstanceRuntime({
      db: this.deps.db,
      instance,
      definition,
      version,
      compiled,
      // Every instance reads chat through its own filter, so filtering is structural rather
      // than something each goof — or each future chat provider — has to remember. It passes
      // everything through today; see `chatSource/filter.ts`.
      chat: new FilteredChatSource(this.deps.chat, resolveChatFilter(instanceId)),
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

  /** Called at boot. Resumes exactly what was live when the process went away. */
  async bootRunning(): Promise<void> {
    const rows = this.deps.db
      .select({ id: goofInstances.id })
      .from(goofInstances)
      .where(eq(goofInstances.running, true))
      .all();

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
   * Every pool command registered across every running instance, deduped.
   *
   * A union rather than a per-instance lookup, because there is one chat channel and every
   * running goof hears all of it. Rehearsal has to match that shape or it would be rehearsing
   * a fan-out the live path does not have.
   */
  poolCommands(): string[] {
    const commands = new Set<string>();
    for (const runtime of this.runtimes.values()) {
      for (const command of runtime.poolCommands()) commands.add(command);
    }
    return [...commands];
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
   * state — i.e. `state.ts` is byte-identical to what the instance runs now. The Versions
   * panel shows this so a rollback that will wipe the board says so first.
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
    return (
      current?.files[BUNDLE_STATE] !== undefined &&
      current.files[BUNDLE_STATE] === next?.files[BUNDLE_STATE]
    );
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
      },
      state: runtime.snapshot(),
      running: runtime.isRunning(),
      chatMode: this.deps.chatMode(),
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
      rehearsal: this.deps.rehearsal(),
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
    this.runtimes.clear();
    this.compiled.clear();
  }
}

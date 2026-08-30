import { and, eq } from "drizzle-orm";
import {
  goofDefinitionVersions,
  goofDefinitions,
  goofInstances,
  type Db,
} from "@goofs/db";
import { SDK_VERSION, type ChatSource } from "@goofs/goof-sdk";
import type { LlmProvider } from "@goofs/llm";
import type { SynthesisResult, TtsRegistry } from "@goofs/tts";
import type { ChatMode, InstanceSnapshot, RuntimeEvent } from "@goofs/types";
import { FilteredChatSource, resolveChatFilter } from "../chatSource/filter";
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

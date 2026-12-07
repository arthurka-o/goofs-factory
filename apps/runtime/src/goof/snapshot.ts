import type { GoofDefinitionRow, GoofDefinitionVersionRow, GoofInstanceRow } from "@goofs/db";
import type { ControlValue } from "@goofs/goof-sdk";
import type { TtsRegistry } from "@goofs/tts";
import type {
  ChatMode,
  GoofStateSnapshot,
  InstanceSnapshot,
  PanelMode,
  VoiceBinding,
} from "@goofs/types";

/** Rows must be re-read fresh: `setInstancePanelMode`/`setInstanceChatMode` mutate the row under a loaded runtime, so a reused row reports a stale mode. */
export interface SnapshotRuntime {
  isRunning(): boolean;
  currentControlValues(): Record<string, ControlValue>;
  currentVoiceBindings(): Record<string, VoiceBinding>;
  currentRequestedVoices(): string[];
  snapshot(): GoofStateSnapshot;
}

/** Everything the projection reads, gathered by the caller. */
export interface SnapshotInput {
  runtime: SnapshotRuntime;
  /** The instance row — read fresh, every time. */
  instance: GoofInstanceRow;
  /** The definition the instance points at. */
  definition: GoofDefinitionRow;
  /** The version the instance pins. */
  version: GoofDefinitionVersionRow;
  /** Undefined until the instance loads; afterwards the router is the live truth and the row differs only during its own mode-change blink. */
  routerChatMode: ChatMode | undefined;
  /** Whether this bundle compiled a `view.tsx` — see `InstanceSnapshot.hasView`. */
  hasView: boolean;
  /** The speech vendors this deployment can reach. */
  tts: TtsRegistry;
  /** The rehearsal state — see `rehearsal.ts`. */
  rehearsal: InstanceSnapshot["rehearsal"];
  /** Metered spend for this instance. */
  usage: InstanceSnapshot["usage"];
}

/** The projection itself: rows and runtime in, the panel's snapshot out. */
export function instanceSnapshot(input: SnapshotInput): InstanceSnapshot {
  const { runtime, instance, definition, version } = input;
  return {
    instance: {
      id: instance.id,
      streamerId: instance.streamerId,
      goofDefinitionId: instance.goofDefinitionId,
      pinnedVersion: instance.pinnedVersion,
      running: runtime.isRunning(),
      controlValues: runtime.currentControlValues(),
      voiceBindings: runtime.currentVoiceBindings(),
      overlayToken: instance.overlayToken,
    },
    definition: {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      kind: definition.kind,
      origin: definition.origin,
      authorStreamerId: definition.authorStreamerId,
      visibility: definition.visibility,
      platforms: definition.platforms,
    },
    state: runtime.snapshot(),
    running: runtime.isRunning(),
    // Both per instance now. The router is the live truth once loaded; the row is what it
    // was built from and they only differ for the row's own blink during a mode change.
    panelMode: (instance.panelMode as PanelMode) ?? "live",
    chatMode: input.routerChatMode ?? (instance.chatMode as ChatMode) ?? "live",
    bundleHash: version.bundleHash,
    hasView: input.hasView,
    // Every vendor a voice may be bound to, so the panel can offer the choice, plus the
    // one an unbound voice falls back to — which is what "will speech work at all" means.
    tts: {
      providers: input.tts.available.map((p) => ({
        name: p.name,
        audible: p.audible,
        defaultVoiceId: p.defaultVoiceId,
      })),
      defaultProvider: input.tts.default.name,
      configured: input.tts.default.audible,
    },
    requestedVoices: runtime.currentRequestedVoices(),
    rehearsal: input.rehearsal,
    usage: input.usage,
  };
}

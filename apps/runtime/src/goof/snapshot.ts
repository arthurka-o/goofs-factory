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

/**
 * The snapshot **projection**: the shape the panel and the overlay both read, assembled out
 * of a running instance, the rows behind it, and the rehearsal state.
 *
 * Its own module because the projection is a mapping, not a lifecycle: every input is read
 * somewhere else and handed in, so the one rule that matters here — *which side of a mode
 * change wins* — is written once and is the same whoever asks for the snapshot.
 *
 * **The caller still reads the rows, and still reads them fresh.** `setInstancePanelMode`
 * and `setInstanceChatMode` move the instance row's modes under a runtime that stays loaded,
 * so a snapshot that reused the row the runtime was built from would report the mode the
 * streamer chose a minute ago. The re-read is load-bearing; this module never sees a cached
 * row because there is no cache to see.
 */

/**
 * The live instance, read at the moment the snapshot is taken.
 *
 * Structural rather than `GoofInstanceRuntime`: the manager owns the runtime, and the
 * projection needs exactly five answers from it.
 */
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
  /**
   * The chat router's live mode, when the instance is loaded at all. The router is the live
   * truth once loaded; the row is what it was built from, and the two only differ for the
   * row's own blink during a mode change.
   */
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

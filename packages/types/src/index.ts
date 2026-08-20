/**
 * Platform-level types ONLY.
 *
 * The hard rule, and the single thing that would have prevented the first build's failure:
 * **if a type in this package names a concept from one specific goof, it is in the wrong
 * package.** The previous version of this file contained an `OverlayState` with a
 * `selectedViewer` field and a closed `ControlPanelAction` union containing `reroll` — which
 * is how a platform that was supposed to run any goof ended up able to run exactly one.
 *
 * A goof's state is `unknown` here and stays `unknown`. The platform stores it, versions it,
 * broadcasts it, and never looks inside it.
 */
import type { ControlDescriptor, ControlValue, Viewer } from "@goofs/goof-sdk";

export interface Streamer {
  id: string;
  twitchUserId: string | null;
  twitchLogin: string | null;
}

export type GoofKind = "static" | "llm-enabled";
export type GoofOrigin = "generated" | "library";
export type GoofVisibility = "private" | "library";

/** Identity only. The code lives on versions; a streamer's data lives on instances. */
export interface GoofDefinition {
  id: string;
  name: string;
  description: string;
  kind: GoofKind;
  origin: GoofOrigin;
  authorStreamerId: string | null;
  visibility: GoofVisibility;
}

/** One streamer's installation of a definition. Many instances per definition. */
export interface GoofInstance {
  id: string;
  streamerId: string;
  goofDefinitionId: string;
  /** Improving a shared definition must never change it under someone's live stream. */
  pinnedVersion: number;
  /** Persisted, so a runtime restart resumes exactly what was live. */
  running: boolean;
  controlValues: Record<string, ControlValue>;
  /** Voice alias -> the configured TTS provider's voice id. */
  voiceBindings: Record<string, string>;
  overlayToken: string;
}

/**
 * The platform's entire view of a goof's state. `data` is opaque: stored, versioned, and
 * broadcast, never parsed.
 */
export interface GoofStateSnapshot {
  goofInstanceId: string;
  /** Monotonic revision counter, so a client can discard an out-of-order push. */
  version: number;
  updatedAt: string;
  data: unknown;
  /** The goof's currently published controls, stored so the panel renders before it starts. */
  controls: ControlDescriptor[];
  /** Opt-in viewer pools by command, so a mid-stream restart doesn't force everyone to re-join. */
  pool: Record<string, Viewer[]>;
}

/* --------------------------------------------------------------------------------------- */
/* Wire envelopes                                                                            */
/* --------------------------------------------------------------------------------------- */

/**
 * Runtime -> browser, over the per-instance WebSocket. The runtime is the only publisher;
 * the overlay and the control panel are read-only subscribers.
 */
export type RuntimeEvent =
  | { type: "state"; goofInstanceId: string; version: number; data: unknown }
  | { type: "controls"; goofInstanceId: string; controls: ControlDescriptor[] }
  | {
      type: "speech";
      goofInstanceId: string;
      /** Which speaker channel this belongs to; the view binds a component to the same name. */
      speaker: string;
      audioUrl: string;
      text: string;
    }
  | { type: "lifecycle"; goofInstanceId: string; running: boolean }
  | {
      type: "log";
      goofInstanceId: string;
      level: "info" | "warn" | "error";
      message: string;
      at: string;
    };

/**
 * Browser -> runtime (via the web app's API route). Open by construction: `controlId` is a
 * free-form string and this is never an enumerated union of one goof's actions.
 */
export interface ControlDispatch {
  goofInstanceId: string;
  controlId: string;
  value: ControlValue;
}

/**
 * Platform controls are deliberately a *separate* channel from goof controls. Dry/live,
 * simulated injection, reset, start/stop belong to the harness — mixing them into the same
 * union as a goof's own controls is part of why closing that union felt natural last time.
 */
export type PlatformAction =
  | { type: "start" }
  | { type: "stop" }
  | { type: "resetState" }
  | { type: "setChatMode"; mode: ChatMode }
  | { type: "injectChatMessage"; userLogin: string; text: string }
  /** Audio is the platform's, so binding voices is a platform control, not a goof's. */
  | { type: "setVoiceBindings"; bindings: Record<string, string> };

export type ChatMode = "dry" | "live";

/**
 * What one instance has spent, in the quantities vendors actually bill on.
 *
 * Raw metered quantities, never money and never goof tokens: the rates are an open question
 * and will change independently of anything here, so applying one at this layer would mean
 * un-applying it to reprice history. `providers` is what makes the numbers priceable — the
 * same character count costs differently per vendor, which is the whole reason the provider
 * is recorded per call.
 */
export interface InstanceUsage {
  tts: { calls: number; characters: number };
  llm: { calls: number; inputTokens: number; outputTokens: number };
  /** Every vendor this instance has actually reached, sorted. */
  providers: string[];
}

/** REST snapshot both the overlay and the panel fetch on mount, before subscribing. */
export interface InstanceSnapshot {
  instance: GoofInstance;
  definition: GoofDefinition;
  state: GoofStateSnapshot;
  running: boolean;
  chatMode: ChatMode;
  bundleHash: string;
  /** Which TTS vendor is configured, and whether speech will be audible at all. */
  tts: { provider: string; configured: boolean };
  /** Voice aliases this goof has actually asked for, so the panel can offer bindings. */
  requestedVoices: string[];
  /**
   * Metered spend for this instance. On the snapshot rather than pushed over the socket
   * because it changes at the rate external calls happen, not at frame rate, and the panel
   * already resyncs after every dispatch.
   */
  usage: InstanceUsage;
}

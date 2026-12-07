/**
 * Platform-level types only: a type naming a concept from one specific goof belongs in that goof's package.
 * A goof's state is `unknown` here and stays `unknown`.
 */
import type {
  ChatMessage,
  ControlDescriptor,
  ControlValue,
  GoofCapability,
  PlatformId,
  Viewer,
} from "@goofs/goof-sdk";

export * from "./generation";

import type { Scenario } from "./generation";

export type { PlatformId } from "@goofs/goof-sdk";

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
  /** The streaming platform(s) this goof targets — picked at step 0, fixed for the definition. */
  platforms: PlatformId[];
  /**
   * The living copy of the approved scenarios — see `goof_definitions.scenarios`. Optional
   * because a snapshot does not always carry it and pre-step-13 definitions do not have one.
   */
  scenarios?: Scenario[] | null;
  /** Set when this private definition started as a fork of a library goof. */
  forkedFrom?: { definitionId: string; version: number } | null;
}

/**
 * A library goof as the browse list renders it: one row per `visibility: "library"` definition,
 * joined to its latest version.
 */
export interface LibraryGoofSummary {
  definitionId: string;
  name: string;
  description: string;
  latestVersion: number;
  capabilities: GoofCapability[];
  /** The latest version's changelog, when it has one. */
  changelog?: string[] | null;
  /**
   * The streamer's existing instance of this definition, if they already added it. One
   * installation per library definition: the card opens this instead of adding another.
   */
  installedInstanceId?: string | null;
}

/**
 * Deleting a `library` goof is reinstallable.
 * Deleting a `custom` instance also destroys its versions and changelog; nothing regenerates that code.
 */
export interface DeleteImpact {
  kind: "library" | "custom";
  goofName: string;
  reinstallable: boolean;
  versionCount: number;
  forkedFromLibrary: boolean;
  /** True once the goof has been revised past v1 — the case a generic warning undersells. */
  revised: boolean;
}

/**
 * One row of a goof's version history, for the Versions panel: rollback targets, the changelog
 * that explains each, and whether switching to it keeps the goof's current state.
 */
export interface VersionSummary {
  version: number;
  parentVersion: number | null;
  changelog: string[] | null;
  compiledAt: string;
  /** True when this version is the one the instance being viewed currently pins. */
  pinned: boolean;
  /** True when this version's `state.ts` is byte-identical to the pinned one; false means switching resets live state and pool. */
  stateCompatibleWithPinned: boolean;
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
  /** Voice alias -> the vendor and voice bound to that role. */
  voiceBindings: Record<string, VoiceBinding>;
  overlayToken: string;
}

/** `provider` is an open string, not a closed vendor union; the registry validates it at synthesis time and falls back instead of failing. */
export interface VoiceBinding {
  provider: string;
  /** The vendor's own voice id. Empty means "that vendor's default voice". */
  voiceId: string;
}

/** One vendor this deployment can actually reach, as the panel needs to render it. */
export interface TtsProviderInfo {
  name: string;
  /** Whether speech from this vendor is audible at all — `silent` is not. */
  audible: boolean;
  /** What a binding to this vendor gets when it names no voice. */
  defaultVoiceId: string;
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

/* Runtime -> browser over the per-instance WebSocket. The panel is a read-only subscriber; the overlay sends back only `speechEnded` and `audioEnded`. */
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
      /** Correlates this line with the `speechEnded` the overlay sends back when it stops. */
      speechId: string;
    }
  | {
      type: "audio";
      goofInstanceId: string;
      /** The stored clip URL for the audio control that fired. */
      url: string;
      /** Which audio control fired it; the overlay keys one playback channel per control, so
       *  mashing one pad restarts that clip while different pads overlap. */
      controlId: string;
      /** Playback gain 0–1. Set only by goof-triggered playback (`goof.audio.play`); a panel
       *  press carries neither this nor `loop`. Absent means unity. */
      gain?: number;
      /** Loop until an `audioStop` for the same `controlId`. Goof-triggered playback only. */
      loop?: boolean;
      /** Generated per dispatch even when nothing waits on it; `audioEnded` must tolerate ids nobody registered. */
      id: string;
    }
  | {
      /** A goof called `goof.audio.stop(controlId)` — end whatever is playing on that channel. */
      type: "audioStop";
      goofInstanceId: string;
      controlId: string;
    }
  | { type: "lifecycle"; goofInstanceId: string; running: boolean }
  | {
      type: "log";
      goofInstanceId: string;
      level: "info" | "warn" | "error";
      message: string;
      at: string;
    }
  /** Only messages the goof actually saw, after filtering. Real and simulated chat are indistinguishable here, to the panel and to the goof. */
  | { type: "chat"; goofInstanceId: string; message: ChatMessage }
  /**
   * `step` announces an action, `assert` one assertion, `done` ends the run; `stopped` means cut short.
   * In `step` mode the runtime pauses after each step until `takeStep` arrives.
   */
  | {
      type: "take";
      goofInstanceId: string;
      phase: "step" | "assert" | "done";
      /** 0-based index of the current step within the case. */
      step: number;
      /** What this step or assertion is, in a few words. */
      label: string;
      /** Present on `phase: "assert"`. */
      passed?: boolean;
      /** Present on `phase: "done"`. */
      stopped?: boolean;
    };

/**
 * Overlay -> runtime on the same WebSocket. Only the overlay knows when playback ended.
 * Untrusted input: the overlay URL may be public — validate the shape, ignore unknown events.
 */
export type OverlayEvent =
  | {
      type: "speechEnded";
      /** The id from the `speech` event this is reporting the end of. */
      speechId: string;
    }
  | {
      type: "audioEnded";
      /** The id from the `audio` event this is reporting the end of. */
      clipId: string;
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

/** Platform actions stay separate from goof controls; this union is open — never close it around one goof's actions. */
export type PlatformAction =
  | { type: "start" }
  | { type: "stop" }
  | { type: "resetState" }
  /** Per instance: `live` pins chat to the real platform and hides the sub-switch; `test` shows rehearsal tooling and defaults chat to simulated. */
  | { type: "setPanelMode"; mode: PanelMode }
  /**
   * The chat-source axis, valid only while `panelMode` is `test`: `dry` reads the fabricated
   * cast, `live` reads the real channel without leaving the test surface.
   */
  | { type: "setChatMode"; mode: ChatMode }
  | { type: "injectChatMessage"; userLogin: string; text: string }
  /** Playing a take resets the instance first: cases run against `initialState`, so the take must not reach the goof's control surface. */
  | { type: "playTake"; index: number; mode: "auto" | "step" }
  | { type: "stopTake" }
  /** Advance one step while a take is playing in `step` mode. */
  | { type: "takeStep" }
  /** Ambient chatter from a fixed pool at a fixed rate: no model, no cost, no pool joins. */
  | { type: "setFiller"; on: boolean }
  /** Audio is the platform's, so binding voices — and vendors — is a platform control. */
  | { type: "setVoiceBindings"; bindings: Record<string, VoiceBinding> };

export type ChatMode = "dry" | "live";

/** Which control surface an instance opens in. Independent of `ChatMode` in `test`; locked together in `live`. */
export type PanelMode = "live" | "test";

/** Raw metered quantities, never money: vendor rates change independently, so applying one here would require un-applying it to reprice history. */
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
  /** Which surface the panel opens in. Reported, never routed on, never seen by a goof. */
  panelMode: PanelMode;
  /** Which chat source this instance is subscribed to. `test` panels may toggle it; `live` pins it. */
  chatMode: ChatMode;
  bundleHash: string;
  /**
   * Whether this bundle compiled a `view.tsx`. `view.tsx` is optional — a soundboard has no
   * overlay presence — and the host must not try to fetch a chunk that was never emitted.
   */
  hasView: boolean;
  tts: {
    providers: TtsProviderInfo[];
    defaultProvider: string;
    configured: boolean;
  };
  /** Voice aliases this goof has actually asked for, so the panel can offer bindings. */
  requestedVoices: string[];
  /** Filler is process-wide: another tab may have started it. Per-step progress rides the `take` event, not the snapshot. */
  rehearsal: {
    filler: boolean;
    /** `demonstrates` is the 1-based approved scenario this take demos; `beats` counts `test.beat(...)` pause points. */
    takes: { index: number; name: string; beats: number; demonstrates?: number }[];
    playing: { index: number; name: string; mode: "auto" | "step" } | null;
  };
  usage: InstanceUsage;
}
/** `overridden` marks a build that went past a triage refusal on the streamer's insistence — no other field records it. */
export interface GoofSpec {
  /** The description this was built from — after any narrowing the streamer accepted. */
  description: string;
  /** Omitted or empty on bundles built before the platform pick existed; read as `["twitch"]`. */
  platforms?: PlatformId[];
  /** The sentences they approved. Empty for a bundle generated before or without them. */
  scenarios: Scenario[];
  /** True when this was built past a triage refusal, on the streamer's insistence. */
  overridden?: boolean;
}

/** `provider.real` must not be omitted: a real provider costs money, and the confirmation must name it. */
export interface CreateContext {
  provider: { name: string; model: string; real: boolean };
  /** A description known to produce a working goof, shown as the placeholder. */
  placeholder: string;
  /** Seeded descriptions known to produce a working goof, offered as quick starts. */
  examples: { name: string; description: string }[];
  /**
   * The platforms a goof can target — the step-0 pick. v1 is a 1-of-N with Twitch the only
   * option; `default` is what a streamer who does not touch the control gets.
   */
  platforms: { options: { id: PlatformId; label: string }[]; default: PlatformId[] };
}

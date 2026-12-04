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
import type {
  ChatMessage,
  ControlDescriptor,
  ControlValue,
  GoofCapability,
  PlatformId,
  Viewer,
} from "@goofs/goof-sdk";

// The vocabulary of a generation run: sentences, problems, usage, events, the job. Everything
// that used to be here under `Generation*` names is either in that file or gone with the code
// that spoke it.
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
 * What deleting an installed goof will destroy — the confirm dialog is built from this.
 *
 * `library`: only the installation and its live state go; "Add to my goofs" brings back a
 * fresh copy, so `reinstallable` is true. `custom`: the instance is the only handle on a
 * private definition (generated from a description, or forked from a library goof), so its
 * `versionCount` versions and the changelog go with it and nothing regenerates that code.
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
  /**
   * Whether `state.ts` is byte-identical to the pinned version's — i.e. switching to this
   * version can keep the goof's live state and pool, or must reset them (with the streamer's
   * confirmation).
   */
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

/**
 * One role's voice: which vendor, and that vendor's own id for the voice.
 *
 * **The vendor is part of the binding, not a property of the deployment.** One goof
 * legitimately wants two speakers on two vendors — a cheap voice for filler and an expensive
 * one for the line that lands — and which vendor is worth paying for is a judgement per role.
 * A process-wide provider made that unexpressible, and made the `provider` recorded on every
 * usage row nearly redundant, since every row in a deploy carried the same value.
 *
 * `provider` is a plain string rather than a union of vendor names, deliberately: this type is
 * stored on an instance and read by the panel, and a closed union here would mean a schema
 * change every time a vendor is added — the exact shape of mistake the first build made with
 * its closed control union. The registry validates the name at synthesis time and falls back
 * rather than failing.
 */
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

/* --------------------------------------------------------------------------------------- */
/* Wire envelopes                                                                            */
/* --------------------------------------------------------------------------------------- */

/**
 * Runtime -> browser, over the per-instance WebSocket.
 *
 * Very nearly one-way: the runtime publishes and the panel is a read-only subscriber. The
 * overlay sends exactly one thing back — see `OverlayEvent` — because it is the only party
 * that knows when a line stopped playing.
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
      /**
       * Correlates this clip with the `audioEnded` the overlay sends back when it stops.
       * Generated per dispatch, same as `speech.speechId` — including a panel press, which
       * nothing is ever waiting on. An id nobody registered against is exactly the "unknown
       * id" case `audioEnded` already has to tolerate, so there is no second code path for
       * "this dispatch doesn't need one."
       */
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
  /**
   * Every chat message this instance's goof actually saw, after filtering — real or simulated,
   * the panel cannot tell and neither can the goof. Pushed so the control panel's chat feed is
   * the real thing rather than a mock; the goof state is unaffected by whether anyone is
   * watching it arrive.
   */
  | { type: "chat"; goofInstanceId: string; message: ChatMessage }
  /**
   * Progress of a take (a `logic.test.ts` case played live). `step` announces an action about
   * to run or just run; `assert` carries one assertion's outcome; `done` ends the run, with
   * `stopped` true if the streamer cut it short. In `step` mode the runtime pauses after each
   * `step` until a `takeStep` action arrives.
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
 * Overlay -> runtime, back up the same per-instance WebSocket.
 *
 * The reason this direction has to exist at all: **only the overlay knows when a line or a
 * clip finished playing.** The runtime dispatches audio and hears nothing back, so before
 * `speechEnded` existed it approximated playback duration from character count, and a goof
 * sequencing a cast could only sleep and hope. `tts.speak(text, { await: true })` is what that
 * event makes honest; `audioEnded` does the same for `goof.audio.play(id, { await: true })`.
 *
 * Kept as its own union rather than folded into `RuntimeEvent` because the direction is the
 * point: anything here is *untrusted browser input* reaching a process that trusts its own
 * events, and the two must not be confusable at a glance. The runtime validates the shape and
 * ignores anything it does not recognise — a Browser Source is reachable by anyone holding
 * the overlay URL.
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

/**
 * Platform controls are deliberately a *separate* channel from goof controls. Dry/live,
 * simulated injection, reset, start/stop belong to the harness — mixing them into the same
 * union as a goof's own controls is part of why closing that union felt natural last time.
 */
export type PlatformAction =
  | { type: "start" }
  | { type: "stop" }
  | { type: "resetState" }
  /**
   * The panel axis: which surface this instance opens in. `live` pins the chat source to the
   * real platform and hides the sub-switch; `test` reveals the rehearsal tooling and defaults
   * the chat source back to simulated. Per instance — one goof on air while another is being
   * built is the case this exists for.
   */
  | { type: "setPanelMode"; mode: PanelMode }
  /**
   * The chat-source axis, valid only while `panelMode` is `test`: `dry` reads the fabricated
   * cast, `live` reads the real channel without leaving the test surface.
   */
  | { type: "setChatMode"; mode: ChatMode }
  | { type: "injectChatMessage"; userLogin: string; text: string }
  /**
   * Rehearsal's primary tool: play one of this goof's own `logic.test.ts` cases against the
   * live instance so the streamer can watch it unfold on the overlay. `index` is into the
   * compiled bundle's case list; `mode` is `auto` (paced) or `step` (advance on `takeStep`).
   *
   * Playing a take resets the instance first — the case is written against `initialState` — so
   * this is platform, not goof: nothing about it may reach the goof's control surface, and the
   * goof cannot tell a take from real chat.
   */
  | { type: "playTake"; index: number; mode: "auto" | "step" }
  | { type: "stopTake" }
  /** Advance one step while a take is playing in `step` mode. */
  | { type: "takeStep" }
  /**
   * Ambient chatter: canned lines from a fixed pool at a fixed rate, so the panel is not
   * frozen while the streamer eyeballs the overlay. No model, no cost, no pool joins — it
   * tests nothing and does not pretend to.
   */
  | { type: "setFiller"; on: boolean }
  /** Audio is the platform's, so binding voices — and vendors — is a platform control. */
  | { type: "setVoiceBindings"; bindings: Record<string, VoiceBinding> };

export type ChatMode = "dry" | "live";

/**
 * Which control surface an instance opens in. Distinct from `ChatMode` because the two axes
 * move independently in `test` — a streamer can rehearse against fabricated chat or watch the
 * real channel without leaving the test tooling — and are locked together in `live`.
 */
export type PanelMode = "live" | "test";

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
  /**
   * Every vendor a voice may be bound to here, which one an unbound voice falls back to, and
   * whether that fallback is audible at all. A list rather than one name, because a voice
   * binds to a vendor and the panel has to offer the choice.
   */
  tts: {
    providers: TtsProviderInfo[];
    defaultProvider: string;
    configured: boolean;
  };
  /** Voice aliases this goof has actually asked for, so the panel can offer bindings. */
  requestedVoices: string[];
  /**
   * Rehearsal's state. Reported so the panel shows what is actually happening rather than what
   * it last asked for — filler is process-wide, so another tab could have started it.
   *
   * `takes` is this goof's `logic.test.ts` cases, in bundle order — the situations the streamer
   * can play. `playing` is the one in flight, if any; its per-step progress and assertion
   * results ride the `take` RuntimeEvent rather than the snapshot, since they change faster
   * than a resync.
   */
  rehearsal: {
    filler: boolean;
    /**
     * `demonstrates` is the 1-based approved scenario this take is the watchable demo of, when
     * the case carries the tag — the panel groups takes under the sentence they illustrate.
     * `beats` is how many `test.beat(...)` pause points the case has: the panel features takes
     * with two or more (the headline situations) and folds the rest away as quick checks.
     */
    takes: { index: number; name: string; beats: number; demonstrates?: number }[];
    playing: { index: number; name: string; mode: "auto" | "step" } | null;
  };
  /**
   * Metered spend for this instance. On the snapshot rather than pushed over the socket
   * because it changes at the rate external calls happen, not at frame rate, and the panel
   * already resyncs after every dispatch.
   */
  usage: InstanceUsage;
}
/**
 * What a stored version was generated from, frozen beside the code it produced.
 *
 * Lives on the version row rather than the definition because it is the *frozen* half: the
 * definition keeps the streamer's description as a living string they can rewrite, and this
 * says what the bundle in this row was actually built against. "What was this generated from?"
 * stops being answerable the moment those two are the same field.
 *
 * `overridden` is here for the one fact reconstructible from nothing else: a goof built by
 * saying "build it anyway" past a refusal was known to be doubtful when it was built, and a
 * version row that does not say so looks exactly like one nobody had reservations about.
 */
export interface GoofSpec {
  /** The description this was built from — after any narrowing the streamer accepted. */
  description: string;
  /**
   * The platform(s) the goof targeted when this version was built. Frozen here beside the code,
   * because the platform pick selects the surface the bundle was generated against. Omitted /
   * empty on a bundle generated before step 0 existed — read as `["twitch"]`, which is what
   * every such bundle actually targeted.
   */
  platforms?: PlatformId[];
  /** The sentences they approved. Empty for a bundle generated before or without them. */
  scenarios: Scenario[];
  /** True when this was built past a triage refusal, on the streamer's insistence. */
  overridden?: boolean;
}

/**
 * What the describe screen needs before a streamer types anything.
 *
 * `provider.real` is the one field the screen must not omit: generation against a configured
 * vendor costs money, and the confirmation that says so has to name what it is about to call.
 */
export interface CreateContext {
  provider: { name: string; model: string; real: boolean };
  /** A description known to produce a working goof, shown as the placeholder. */
  placeholder: string;
  /**
   * The platforms a goof can target — the step-0 pick. v1 is a 1-of-N with Twitch the only
   * option; `default` is what a streamer who does not touch the control gets.
   */
  platforms: { options: { id: PlatformId; label: string }[]; default: PlatformId[] };
}

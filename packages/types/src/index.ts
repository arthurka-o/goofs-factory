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

// The generation-run vocabulary of the harness rewrite. The `Generation*` types further down
// are what the current runtime and web speak; they go when that code does.
export * from "./generation";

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
 * A generation in flight, as the create screen sees it.
 *
 * Here rather than in the runtime because it crosses a process boundary: the runtime writes
 * it, a Next route proxies it, and a client component renders it. Retyping it in the web app
 * would make the two halves of one flow free to disagree about what "failed" carries.
 *
 * Nothing on it is goof-specific — a round, a token count and an outcome describe generating
 * anything, and the goof's own vocabulary never appears.
 */
export type GenerationStatus = "running" | "done" | "failed" | "blocked" | "scenarios";

/**
 * One sentence of what the goof will do, in the streamer's language, before any code exists.
 *
 * The unit of the scenario-review step: a model that misread the description writes tests
 * encoding the misreading, code that passes them, and reports success — green suite, wrong
 * goof. Five sentences in front of a person catches that in seconds, and catches it *before*
 * code exists to freeze it.
 *
 * `text` is what the streamer reads and edits, and it becomes the name of the test case that
 * asserts it, so a failure reports as "Rerolling before anyone has joined does nothing" rather
 * than as an assertion diff.
 */
export interface Scenario {
  text: string;
  /**
   * Whether this sentence describes the goof acting **under the streamer's identity** —
   * posting in their channel, where viewers cannot tell it from something they typed.
   *
   * A flag rather than a matter of the model's taste, because the one near miss this flow has
   * had was exactly this: spotlight announced every pick in the channel, nobody noticed until
   * its streamer asked why it was talking for them, and the missing scenario was the only one
   * where the goof acted outward. With this, a bundle that declares `chat:send` against a
   * scenario set with nothing outward in it is a validation problem rather than a surprise on
   * a live channel.
   */
  outward: boolean;
}

/**
 * A sentence the streamer wrote that triage will not accept, and why — carried per sentence
 * rather than for the set.
 *
 * A verdict lands **inline on the offending sentence**: that one parks, the rest proceed.
 * Losing one scenario should not lose the goof, and by this point the streamer has a goof in
 * progress rather than a description, so the wall `TriageReport` produces would be the wrong
 * shape of answer.
 */
export interface ScenarioProblem {
  /** Index into the submitted list. */
  index: number;
  /** Addressed to the streamer, in the same voice as `TriageReport.reason`. */
  reason: string;
  /** What the platform has no way to do, when that is what is wrong with the sentence. */
  missing?: string;
}

/**
 * A triage verdict, as the screen has to present it.
 *
 * Three outcomes and not two, because *we cannot* and *we will not* have to read differently:
 * one is a missing capability that might arrive, the other is a decision. Blurring them turns
 * a refusal into a perceived roadmap item. `partial` is the third, and the one triage is meant
 * to prefer — one impossible clause on an otherwise ordinary goof.
 */
export type TriageOutcome = "cannot_build" | "will_not_build" | "partial";

export interface TriageReport {
  outcome: TriageOutcome;
  /** Addressed to the streamer. For a refusal it is the entire message they get. */
  reason: string;
  /** `cannot_build`: what the platform has no way to do, in plain words. */
  missing?: string;
  /** `partial`: the clause set aside, and the description that would be built instead. */
  dropped?: string;
  buildable?: string;
  /**
   * Whether "build it anyway" is offered.
   *
   * True for a missing capability — triage is a filter and a wrong no is the expensive
   * mistake, so the streamer keeps the last word. False for a policy refusal, where an
   * override the streamer controls is not a policy.
   */
  overridable: boolean;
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
 * A scenario on its way back from the review screen.
 *
 * `edited` is what scopes the second triage pass: only sentences the streamer wrote or
 * changed are re-judged, because an untouched draft came from a description that has already
 * been through the gate. Most approvals change nothing and so cost nothing.
 *
 * It is also, deliberately, the way past a wrong no. A sentence triage set aside comes back
 * flagged; resubmitting it **untouched** marks it unedited, which is not re-judged and is
 * therefore built. The streamer keeps the last word here for the same reason they keep it at
 * step 2 — a wrong refusal is the expensive mistake, and one that cannot be argued with is the
 * expensive mistake with no recourse.
 */
export interface SubmittedScenario extends Scenario {
  edited: boolean;
}

export interface GenerationRound {
  round: number;
  /** Empty when the round produced a valid bundle. Already formatted for reading. */
  problems: string[];
  inputTokens: number;
  outputTokens: number;
}

/**
 * What a generation is doing right now, in the words someone waiting would use.
 *
 * Deliberately a copy of `@goofs/codegen`'s union rather than an import of it: this package is
 * the wire vocabulary and depends on nothing, and codegen's is a subset of this so the runtime
 * assigns one to the other without a cast. Three phases are reported only here, all for the
 * same reason — they happen outside the repair loop: `triaging` and `drafting` before it, and
 * `compiling` after it has handed the bundle back.
 */
export type GenerationPhase =
  | "triaging"
  | "drafting"
  | "specifying"
  | "writing"
  | "fixing"
  | "checking"
  | "testing"
  | "compiling"
  /** Step 13: the first round of a revision, editing the current bundle rather than writing one. */
  | "revising";

export interface GenerationJob {
  id: string;
  /** The streamer's own words, kept so a failed screen can offer them back for editing. */
  description: string;
  /** The platform(s) picked at step 0, carried through both phases of the generation. */
  platforms: PlatformId[];
  status: GenerationStatus;
  /** What it is doing now, so a minute inside one round is not a minute of silence. */
  phase?: GenerationPhase;
  /** Which round that phase belongs to, and the cap it is counting against. */
  round: number;
  maxRounds: number;
  rounds: GenerationRound[];
  /** Set once the bundle is stored and installed — where the streamer is sent next. */
  instanceId?: string;
  definitionId?: string;
  /** What the model called the goof, and its one-line summary of what it wrote. */
  name?: string;
  summary?: string;
  /** Why it could not be accepted, in the same vocabulary the rounds report. */
  problems?: string[];
  /**
   * The streamer's own sentences that the last round could not satisfy — the escalation
   * vocabulary for a non-converging run.
   *
   * `problems` is `file:line: message` written for a repair round; a streamer cannot act on
   * "logic.test.ts:0: …". These are the approved scenarios whose test case failed, matched
   * back by name, so a give-up screen can say *"it could not get this right"* and point at the
   * sentence to reword rather than at an assertion. Empty when a run failed for a reason that
   * is not a failing scenario (a compile error, an empty draft, a vendor fault).
   */
  failingScenarios?: string[];
  error?: string;
  /**
   * Set when triage did not wave the description straight through — on a `blocked` job, and
   * also on one that ran, since a partial yes that the streamer confirmed is the reason the
   * goof it gets is narrower than the goof it asked for.
   */
  triage?: TriageReport;
  /**
   * What the goof will do, as sentences — set on a job that stopped at `scenarios` for the
   * streamer to approve, and carried on the build job that was started from them.
   *
   * The review pause lives in the browser rather than in this job: a job holding a human
   * stall would be lost by every `tsx watch` restart, taking sentences that were paid for
   * with it. So a draft job **ends** here, and approving starts a second job carrying the
   * approved set.
   */
  scenarios?: Scenario[];
  /** Sentences the streamer wrote that the second triage pass would not accept. */
  scenarioProblems?: ScenarioProblem[];
  /**
   * The streamer answered a refusal with "build it anyway".
   *
   * Public rather than internal because the flow is two calls now, and the browser is what
   * carries the fact between them: a goof approved through the review screen has to still be
   * marked as one that was built past a no, and this is the only thing that remembers.
   */
  overridden?: boolean;
  /**
   * Set on a **step-13 revision** job instead of `instanceId`: the definition that got a new
   * version and which version it is. The instance is not repinned by the job — the streamer
   * promotes from the Versions panel — so the screen ends on "v{revisedVersion} is ready"
   * rather than navigating anywhere.
   */
  revisedVersion?: number;
  startedAt: number;
  finishedAt?: number;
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

/**
 * The generation event log — one append-only stream per run, in `generation_runs` and
 * `generation_events`.
 *
 * It is three things at once: the round-level debug record (it replaced
 * `goof_generation_attempts`), the request log (every description with its verdict, sentences
 * and outcome — the only thing that says where triage's line falls or what to build next), and
 * the data a "why did my goof come out like this" screen will render.
 *
 * **The step vocabulary lives here, not in the schema.** `kind` is stored as a bare string so
 * that adding, removing or reordering a pipeline step needs no migration; this union is the
 * known set, for the reader that maps a kind to a streamer-facing label. That mapping is a web
 * concern and must not appear in a shared package — the same rule the rest of the platform
 * follows. The DB knows only: a run has ordered events, each with an envelope and a JSON
 * `payload` whose shape depends on the kind.
 */
export type GenerationOrigin = "web" | "cli";

/**
 * How a run ended. Set once, when it finishes; null while it is still going. Open vocabulary —
 * a new terminal state is a new string here, not a schema change.
 *
 * A generation is **two runs**, not one: the draft phase and the build phase are separate
 * `start()` calls with the pause between them living in the browser (a parked job would be
 * lost by a `tsx watch` restart). So `"drafted"` is a real terminal state — the run handed
 * sentences to the screen and stopped — and whether the streamer came back is answered by
 * looking for a later run with the same streamer and description. There is deliberately no
 * `runId` threaded through the review pause; the `decision` event on the build run carries the
 * submitted sentences, which is what "was the draft edited heavily" actually needs.
 */
export type GenerationOutcome =
  | "built"
  /** Step 13: a new version was written into an existing definition. `definitionId` is set. */
  | "revised"
  | "drafted"
  | "refused"
  | "failed-empty-draft"
  | "failed-nonconvergent"
  /**
   * A repair round came back with the identical `problems` its predecessor had — see
   * `GenerationResult.stuck` in `@goofs/codegen`. Distinct from `failed-nonconvergent` because
   * the cause is not the streamer's sentence: no round was ever going to satisfy an assertion
   * `logic.test.ts` cannot pass, so the job carries no `failingScenarios` and the streamer is
   * not told to reword anything.
   */
  | "failed-stuck"
  | "failed-compile"
  | "failed-error"
  /**
   * The streamer stopped the run mid-loop. Whatever rounds had already finished wrote their
   * tokens and bundles to the event log; rounds that had not started never did. The
   * distinction from `failed-error` is that nothing went wrong — the streamer decided the
   * spend was not worth the next round.
   */
  | "cancelled";

/** The known event kinds. Widened to `string` at the column; new kinds need no migration. */
export type GenerationEventKind =
  | "triage"
  | "draft"
  | "decision"
  | "triage-review"
  /** Step 13: the streamer's feedback, and the scenario diff it produced. */
  | "revise"
  | "write-tests"
  | "round"
  | "compile"
  /** Step 13: the plain-language changelog written for the new version. */
  | "changelog"
  | "install"
  /**
   * v2: a tool the model invoked during a round (`lookup` or `submit_answer`).
   * Two rows per call: `"tool-call"` written before the tool runs, `"tool-result"` written
   * after with the answer or error. The dashboard's "model activity" timeline reads them
   * in order.
   */
  | "tool-call"
  | "tool-result"
  /**
   * A vendor call completed and was billed but its output was unusable — JSON that would not
   * parse, or parsed JSON that did not match the zod schema. The full response text and the
   * parse / validation cause are on the payload, because "the model answered outside the
   * requested schema" with no way to see *what* it answered is not debuggable.
   *
   * Written both during the retry loop (one per failed attempt) and once at terminal failure
   * if every retry also failed. The retry attempt's payload carries `retrying: true`.
   */
  | "error";

export type GenerationEventStatus = "ok" | "failed" | "skipped" | "refused" | "running";

/** `kind: "triage"` — step 2, and the row a refusal rate is counted from. */
export interface TriageEventPayload {
  verdict: "build" | "cannot_build" | "will_not_build";
  /** Streamer-facing, exactly as `TriageReport.reason`. */
  reason: string;
  missing?: string;
  dropped?: string;
  buildable?: string;
  /** True when the streamer's "build it anyway" skipped triage entirely (`status: "skipped"`). */
  waved: boolean;
}

/** `kind: "draft"` — the sentences the model wrote, before the streamer touched them. */
export interface DraftEventPayload {
  scenarios: Scenario[];
}

/**
 * `kind: "decision"` — the streamer acting on the review screen. `scenarios` carries the set
 * as submitted (`edited` flags and all), which is what says whether a heavily-rewritten draft
 * was a bad draft or a bad description.
 */
export interface DecisionEventPayload {
  actor: "streamer";
  action: "approved-scenarios" | "edited-scenarios" | "override";
  scenarios?: SubmittedScenario[];
}

/** `kind: "triage-review"` — the second pass, over the sentences the streamer changed. */
export interface TriageReviewEventPayload {
  editedIndices: number[];
  scenarioProblems: ScenarioProblem[];
  /** `[index, outward]` pairs, from `ScenarioTriageResult.reclassified`. */
  reclassified: [number, boolean][];
  refusal?: string;
}

/**
 * `kind: "write-tests"` — the acceptance-test call that runs before round one. Which approved
 * sentences became cases is `decision.scenarios` minus `missing`.
 *
 * `missing` and `typeProblems` are the two things only this call can fix, and both are reported
 * rather than fatal: the file is fixed input for every round after it, so neither is something
 * the repair loop is able to answer.
 */
export interface WriteTestsEventPayload {
  /** Approved sentences that never came back as a case name, after being asked for twice. */
  missing: Scenario[];
  /**
   * Compiler errors still standing in `logic.test.ts` after the one correction, as
   * `{ file, line, message }`. Empty on every healthy run.
   */
  typeProblems: Array<{ file: string; line: number; message: string }>;
  testFile: string;
}

/** `kind: "round"` — a generation or repair round. The bundle it wrote is in the `files` column. */
export interface RoundEventPayload {
  /** Formatted for reading, as `GenerationRound.problems`. Empty on the round that passed. */
  problems: string[];
}

/**
 * v2: `kind: "tool-call"` / `kind: "tool-result"` — one tool invocation during the agent
 * loop, two rows per call (call then result). Ordered by `t` within a round; the dashboard's
 * model activity timeline renders them in order.
 *
 * `args` is the model's argument to the tool (parsed by the tool's zod schema on the
 * `tool-call` row, validated again before being passed to the tool's `execute`). `result`
 * is the string the tool returned, or absent when the tool failed. `durationMs` is wall
 * time from call start to result.
 */
export interface ToolEventPayload {
  /** `lookup` or `submit_answer`. */
  name: string;
  /** The model's argument, as parsed by the tool's zod schema. */
  args?: unknown;
  /** Wall-clock ms since the round started; ordering within a round, not a stopwatch. */
  t: number;
  /** The tool returned a string the model can read. Absent on failure. */
  result?: string;
  /** `false` iff the tool threw — `error` carries the message in that case. */
  ok: boolean;
  /** Wall-clock ms this invocation took to run. Only on `tool-result`. */
  durationMs?: number;
  /** Populated when `ok` is false. */
  error?: string;
  /**
   * `true` on rows 2..N of a batch tool call (`lookup({names: [...]})`). The first row
   * carries the full result body; siblings carry an empty `result` and `batchOf` so
   * the dashboard can group them into one visual entry. Absent on single-call tools and
   * on the first row of a batch.
   */
  batchSibling?: boolean;
  /**
   * The first row's identifying name from the batch — siblings group under this. Combined
   * with the position in the events stream, the dashboard reconstructs "these N rows came
   * from one tool call".
   */
  batchOf?: string;
}

/**
 * One `tool-call` / `tool-result` row as `GET /goofs/jobs/:id` returns it.
 *
 * Raw rather than paired: the runtime hands over what the log holds, ordered by `seq`, and the
 * browser pairs each call with its result. Pairing server-side would be tidier, but the round
 * summary the steps hang off (`RoundView`) is derived on the same side as the pairing, and
 * splitting the two puts the boundary in the wrong place.
 *
 * `round` is here because `payload.t` is milliseconds *since that round started* — on its own
 * it says nothing about which round a step belongs to, and two rounds both starting at 0 would
 * interleave into one stream.
 */
export interface ToolEventView {
  kind: "tool-call" | "tool-result";
  /** 1-based round that wrote the row. Null when the log recorded none. */
  round: number | null;
  payload: ToolEventPayload;
}

/** `kind: "compile"` — the bundle handed to the real loader. `status: "failed"` if it did not. */
export interface CompileEventPayload {
  definitionId?: string;
  version?: number;
  problems?: string[];
}

/** `kind: "install"` — the instance the streamer lands on. */
export interface InstallEventPayload {
  instanceId: string;
}

/**
 * `kind: "revise"` — step 13. The streamer's feedback verbatim, the version it was given
 * against, and the scenario list before and after, so a run reads as "this sentence changed
 * because they asked for X".
 */
export interface ReviseEventPayload {
  feedback: string;
  fromVersion: number;
  previousScenarios: Scenario[];
  amendedScenarios: Scenario[];
}

/** `kind: "changelog"` — the plain-language bullets written for the new version. */
export interface ChangelogEventPayload {
  version: number;
  lines: string[];
  /** What the round admitted it could not fully do, if anything — `GenerationResult.caveats`,
   *  carried here so a changelog that hedges is traceable to why. */
  caveats?: string[];
}

/**
 * `kind: "error"` — a vendor call completed, was billed, and the answer could not be used.
 *
 * The text is stored verbatim even when empty — an empty text is itself the signal (the 16k
 * output cap emptied the response mid-stream), and the difference between "" and a missing
 * field is what tells those two failure modes apart. The cause is stringified because errors
 * do not always survive JSON serialisation intact.
 */
export interface ErrorEventPayload {
  /**
   * Which phase was running when this error fired. Best-effort: the runtime knows the phase it
   * is in, but a model call's inner calls (triage, draft, tests, a round's bundle, a repair)
   * can each throw on their own — the runtime tags the row with the closest phase it can name
   * rather than dropping the row.
   */
  phase?: string;
  /** The error message, as it would reach the panel. */
  message: string;
  /** The model's raw response, or "" if the call returned nothing. */
  text: string;
  /** `SyntaxError` / `ZodError`, stringified so the row is JSON-stable. */
  cause: string;
  /**
   * True for an error that the retry wrapper is about to ask again; false (or absent) for the
   * final error after every retry also failed.
   */
  retrying?: boolean;
}

export type GenerationEventPayload =
  | TriageEventPayload
  | DraftEventPayload
  | DecisionEventPayload
  | TriageReviewEventPayload
  | ReviseEventPayload
  | WriteTestsEventPayload
  | RoundEventPayload
  | ToolEventPayload
  | CompileEventPayload
  | ChangelogEventPayload
  | InstallEventPayload
  | ErrorEventPayload;

// --- Generation timeline view (dashboard's "model activity" panel) ----------------------
//
// A flattened, streamer-facing projection of a generation run. Built from `GenerationJob`
// plus the `generation_events` rows for the run. Lives in `@goofs/types` rather than in the
// web layer because the runtime will produce it server-side once the wiring lands, and the
// mock fixtures today are typed against the same shape.
//
// The shape is deliberately polling-friendly: every field is bounded and stable across polls
// so a 2s poll can deliver new tool rows without the component re-deriving the whole tree.

/** A single tool invocation by the agent loop, as the dashboard renders it. */
export interface ToolStepView {
  /**
   * The kinds the agent exposes today. The decorator (icon, colour) keys off this.
   *
   * - `lookup` — reads one or more SDK members, types, or overlay components. Single-name
   *   calls render as one row per name; batch calls (`lookup({names: [...]})`) render as
   *   one row that expands to show every name inside `batchItems`.
   * - `submit_answer` — the structured bundle answer. Terminal in the v2 loop.
   */
  kind: "lookup" | "submit_answer";
  /**
   * What the model asked for, in the streamer's vocabulary. Examples:
   *
   * - `lookup` (single) → `"chat.onMessage"`, `"ControlDescriptor"`, `"Stage"`
   * - `lookup` (batch, primary row) → `"4 names"` (count)
   * - `submit_answer` → a one-line summary of the bundle (`"5 files · 'Fullscreen image on trigger'"`)
   *
   * Never the raw argument payload — the streamer does not need to see that.
   */
  what: string;
  /**
   * First ~120 chars of the model's reasoning for this step, if captured.
   * Collapsed by default in the UI; full text on expand.
   */
  reasoningPreview?: string;
  /** Full reasoning text, returned on expand. Optional — absent when not captured. */
  reasoningFull?: string;
  /** Wall-clock ms this invocation took. Zero for `submit_answer` (no execution). */
  durationMs?: number;
  /** True iff the tool returned a usable result. False when it threw (e.g. unknown type). */
  ok: boolean;
  /** Error message when `ok` is false. */
  error?: string;
  /** Wall-clock ms since the round started, matching `generation_events.payload.t`. */
  t: number;
  /**
   * For a batch `lookup`, the per-name entries. The primary row's `what` carries the
   * count (`"4 names"`); `batchItems` carries one entry per name with its own `what`.
   * Sibling entries share the primary row's `t` and `durationMs`. Absent on single calls.
   */
  batchItems?: ToolStepView[];
}

/** How a round terminated — drives the UI's badge colour and the pause action. */
export type RoundTermination =
  | "answered"
  /**
   * This round produced problems and a later round fixed them.
   *
   * Its own case because it is the **normal** outcome of a repair loop, not an edge: almost
   * every successful generation has one of these. Folding it into `answered` — which is what
   * the first version of this union did — put "answered" on the one section that failed, with
   * its problems listed directly underneath, and a streamer had no way to tell which rounds
   * of their goof worked first time.
   */
  | "repaired"
  | "budget-exhausted"
  | "stuck"
  | "type-error"
  | "compile-error"
  | "cancelled";

/** One round of the codegen loop, with its tool stream and outcome. */
export interface RoundView {
  /** 1-indexed; round 1 is the first write, round N is the (N-1)th repair. */
  index: number;
  /** The outer-loop phase this round was in. */
  phase: "drafting-bundle" | "checking" | "testing" | "fixing-bundle";
  /**
   * Streamer-facing label, e.g. "Wrote the bundle", "Fixed it (round 2 of 3)".
   * Falls back to a derived title if not provided.
   */
  title: string;
  /** The agent's tool stream for this round. Empty for the checking/testing phases. */
  steps: ToolStepView[];
  /** What came back from validation/tests. Empty on success. */
  problems: string[];
  /** How the round ended. Drives the badge. */
  terminated: RoundTermination;
  /** Wall-clock ms the round took. */
  durationMs: number;
  /** Input tokens billed for this round, summed across the agent's tool turns. */
  inputTokens: number;
  /** Output tokens billed for this round, summed across the agent's tool turns. */
  outputTokens: number;
}

/**
 * Pre-round phases, in order. Empty for revisions (no triage).
 *
 * Each phase is rendered as a single line in the timeline, before the round rows start.
 *
 * **No `specifying` row, on purpose.** "Wrote the acceptance tests" was here and was an
 * implementation fact wearing a progress row: the model writing the test file is how the
 * platform checks itself, and a streamer has no action for it. It was also actively wrong on
 * the review screen — that screen is shown *before* the tests exist, so a ✓ over a phase that
 * had not run was a claim about work that had not happened.
 */
export interface TimelinePreface {
  triage?: {
    verdict: "build" | "cannot_build" | "will_not_build";
    reason?: string;
    durationMs: number;
  };
  drafting?: {
    /** How many sentences the draft produced. The streamer reviews them next. */
    scenarios: number;
    durationMs: number;
  };
}

/**
 * The full view of a generation run. Same shape powers the live dashboard view (one job
 * being polled) and the read-only History view (one finished run from the DB).
 */
export interface GenerationTimelineView {
  /** The job id. Use as the React key when listing. */
  jobId: string;
  /** The streamer's original description. */
  description: string;
  /** What the run is doing now, or what it landed on. */
  status:
    | "running"
    | "done"
    | "failed"
    | "paused"
    | "blocked"
    /** The streamer is being asked to read drafted scenarios before the build runs. */
    | "scenarios";
  /** Pre-round phases. Empty for revisions. */
  preface: TimelinePreface;
  /**
   * Which phase the run is in right now, when it is still going.
   *
   * This is what makes the log build up rather than appear. A `preface` entry only exists once
   * that phase finished, so without this the whole preface pops in at once at the end — the
   * streamer sees "Writing the bundle" for a minute and then three finished rows land
   * together. With it, the next row renders pending and the one before it ticks over, which
   * is both what is happening and what the streamer is waiting on.
   */
  activePhase?: GenerationPhase;
  /**
   * The round the run is on right now, 1-based. Undefined when it is not in the repair loop.
   *
   * Separate from `rounds` because those are the rounds that have *finished*. The run is on
   * `activeRound` and the last completed entry in `rounds` is one behind it for the whole of
   * that round — which is exactly the window where the dashboard had nothing to show and a
   * streamer watched a header say "Round 2 of 3" above a list that ended at round 1.
   */
  activeRound?: number;
  /**
   * The tool steps of `activeRound` so far, for the same reason: the rows are written as the
   * model works, so a live view can show the round in progress doing something rather than
   * only saying that it exists.
   */
  activeSteps?: ToolStepView[];
  /** The round loop, in order. Empty before round 1 lands. */
  rounds: RoundView[];
  /** Total wall time across all rounds + preface. */
  totalDurationMs: number;
  /** Sum of round input tokens + any preface calls (triage, drafting, tests). */
  totalInputTokens: number;
  /** Same, for output. */
  totalOutputTokens: number;
  /**
   * Why the run is paused, if it is. Drives the action buttons on the live view; absent on
   * the History view (terminal runs do not pause).
   */
  pauseReason?: "budget-exhausted" | "stuck" | "test-failed-after-repairs";
  /** One sentence explaining the pause, in the streamer's vocabulary. */
  pauseMessage?: string;
  /** Set when the run succeeded — drives the "Open in panel" button. */
  result?: { definitionId: string; instanceId?: string; name: string };
  /** Set when the run failed. Drives the failure surface. */
  failure?: {
    error?: string;
    problems: string[];
    /** Sentences that matched failing test cases by name — the rework affordance. */
    failingScenarios?: string[];
  };
  /**
   * The sentences the model drafted, present whenever the run got as far as drafting them.
   *
   * On the live view this is the review step — the one place the streamer reads what the
   * goof will do and changes it before anything is built. On the History view it is the
   * record of what a finished goof was approved to do, which is the thing a streamer
   * actually wants when they open an old run and cannot remember what it was.
   *
   * Carries the *drafted* rows rather than the submitted ones: which sentences the streamer
   * changed is what the second triage pass keys off, and the review step is where that flag
   * gets set, not the history.
   */
  draft?: {
    rows: Array<Scenario & { edited: boolean }>;
    /** Triage verdicts that parked individual sentences, by index into `rows`. */
    problems: ScenarioProblem[];
  };
}

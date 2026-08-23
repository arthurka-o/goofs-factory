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
  | { type: "lifecycle"; goofInstanceId: string; running: boolean }
  | {
      type: "log";
      goofInstanceId: string;
      level: "info" | "warn" | "error";
      message: string;
      at: string;
    };

/**
 * Overlay -> runtime, back up the same per-instance WebSocket.
 *
 * The one thing that travels this direction, and the reason it has to exist: **only the
 * overlay knows when a line finished playing.** The runtime dispatches audio and hears
 * nothing back, so before this it approximated playback duration from character count, and a
 * goof sequencing a cast could only sleep and hope. `tts.speak(text, { await: true })` is
 * what this event makes honest.
 *
 * Kept as its own union rather than folded into `RuntimeEvent` because the direction is the
 * point: anything here is *untrusted browser input* reaching a process that trusts its own
 * events, and the two must not be confusable at a glance. The runtime validates the shape and
 * ignores anything it does not recognise — a Browser Source is reachable by anyone holding
 * the overlay URL.
 */
export type OverlayEvent = {
  type: "speechEnded";
  /** The id from the `speech` event this is reporting the end of. */
  speechId: string;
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
  /**
   * Rehearsal's fabricated audience: a cast of viewers who chat on their own and opt into
   * whatever pool commands the running goofs have registered.
   *
   * Platform, not goof, for the same reason dry/live is: the goof must not be able to tell it
   * is being rehearsed, so nothing about this may reach its control surface.
   */
  | { type: "startAutoChatter"; messagesPerMinute?: number }
  | { type: "stopAutoChatter" }
  /**
   * Many messages at once.
   *
   * The load shape this product deliberately causes — `!play` in front of ten thousand people
   * — and the only thing that exercises the three mitigations built for it: frame-rate
   * coalescing, the TTS channel budget, and newest-first drop. `command` sends that text from
   * everyone instead of generated chatter, which is what a join stampede actually looks like.
   */
  | { type: "burstChat"; count: number; command?: string }
  /** Audio is the platform's, so binding voices — and vendors — is a platform control. */
  | { type: "setVoiceBindings"; bindings: Record<string, VoiceBinding> };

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
   * Rehearsal's state. Reported so the panel shows what is actually happening rather than
   * what it last asked for — the cast is process-wide, so another tab could have started it.
   *
   * `generation` names the provider writing the chatter's lines and whether it is a real
   * model, on the same terms as `tts.providers`: a panel that implied a real model was
   * answering when the fixture was would be lying about where the words came from, and about
   * whether they cost anything.
   */
  rehearsal: {
    autoChatter: boolean;
    castSize: number;
    generation: { provider: string; real: boolean };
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
export type GenerationStatus = "running" | "done" | "failed" | "blocked";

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
 * the wire vocabulary and depends on nothing, and the two are structurally identical so the
 * runtime assigns one to the other without a cast. `compiling` is the one phase only reported
 * here, because it happens after the pipeline has handed the bundle back.
 */
export type GenerationPhase =
  | "triaging"
  | "writing"
  | "fixing"
  | "checking"
  | "testing"
  | "compiling";

export interface GenerationJob {
  id: string;
  /** The streamer's own words, kept so a failed screen can offer them back for editing. */
  description: string;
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
  error?: string;
  /**
   * Set when triage did not wave the description straight through — on a `blocked` job, and
   * also on one that ran, since a partial yes that the streamer confirmed is the reason the
   * goof it gets is narrower than the goof it asked for.
   */
  triage?: TriageReport;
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
}

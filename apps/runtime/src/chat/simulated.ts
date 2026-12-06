import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  ChatSource,
  ChatSourceIdentity,
  Unsubscribe,
} from "@goofs/goof-sdk";

/**
 * The fallback identity: a simulator standing in for nothing in particular.
 *
 * Only right when no live provider is being impersonated. `index.ts` passes the identity of the
 * source dry-mode replaces instead, so a goof cannot tell rehearsal from the real thing.
 *
 * The same fallback under another name is the Twitch *platform* simulator's
 * (`REHEARSAL_TWITCH_SOURCE` in `@goofs/twitch`) — one value, declared once per layer. They
 * stay apart while chat stays vendor-neutral: the package that would hold both is a package
 * that is not Twitch's, and there is not one yet.
 */
export const REHEARSAL_SOURCE: ChatSourceIdentity = { id: "rehearsal", label: "Rehearsal" };

/** One fabricated viewer. Stable for the life of the source — see `CAST`. */
export interface CastMember {
  userId: string;
  userLogin: string;
  displayName: string;
}

/**
 * The fabricated viewers, with stable ids.
 *
 * Stable identity is the property that matters. Pools are keyed by `userId` and dedupe on it,
 * `SpeakingAvatar` binds per speaker, and the spotlight goof picks one viewer and keeps talking
 * about them — all meaningless if `pixel_pat` is a different person every message. `inject`
 * synthesises an id from the login it is given; the named cast here is what {@link
 * SimulatedChatSource.startFiller} draws from so ambient chatter has that same continuity.
 */
const CAST: readonly CastMember[] = [
  "pixel_pat",
  "goblin_mode_greg",
  "queue_of_hearts",
  "not_a_bot_2000",
  "lurker_larry",
  "chat_is_this_real",
  "sir_yaps_a_lot",
  "mildly_concerned",
  "banana_forklift",
  "third_time_caller",
  "the_real_mods",
  "afk_but_watching",
].map((login) => ({ userId: `sim-${login}`, userLogin: login, displayName: login }));

/**
 * Filler lines: ambient chat with no bearing on anything.
 *
 * Deliberately generic and deliberately not model-written. Filler exists so the panel's chat
 * pane is not a frozen rectangle while the streamer studies the overlay; it is not a test of
 * anything, so paying a vendor to make it plausible would be paying for nothing. The lines
 * never contain a command — joining a pool is a take's job, where it is deterministic.
 */
const FILLER_LINES = [
  "lets gooo",
  "PogChamp",
  "wait what just happened",
  "this is peak content",
  "first time catching this live",
  "o7",
  "chat is moving fast today",
  "no way",
  "LULW",
  "how long has this been running",
  "the vibes are immaculate",
  "W stream",
];

/** One filler message every this many ms — a conversational trickle, not a load test. */
const FILLER_INTERVAL_MS = 6_000;

export interface SimulatedChatSourceDeps {
  /**
   * Which source this one is standing in for — that is, *who this source is pretending to be*.
   *
   * Configurable rather than fixed, because a goof can see which source a message came from,
   * and a rehearsal that announced itself as a simulator would be a way for a goof to detect it
   * is being rehearsed. Dry-mode's whole premise is that it cannot. It also has to be settable
   * per source for rehearsing a versus goof: two simulated sources, two identities, since a
   * streamer will not multi-stream to two live platforms just to test one.
   */
  source?: ChatSourceIdentity;
}

/**
 * Dry-mode chat: two ways to put a message in front of a goof, neither of which it can tell
 * from the real channel.
 *
 * - **Manual injection** (`inject`), driven from the control panel's compose box, for saying
 *   one specific thing as a named viewer.
 * - **Filler** (`startFiller`/`stopFiller`), a trickle of canned ambient lines so the panel's
 *   chat pane has motion while the streamer watches the overlay.
 *
 * Everything that used to live here — a self-driving cast, batched LLM chatter, bursts, pool
 * auto-joins — is gone. Rehearsing a goof's *behaviour* is now a **take**: one of the goof's
 * own `logic.test.ts` cases replayed against the live instance, driven by `TakePlayer`, which
 * reaches this source only through `inject`.
 */
export class SimulatedChatSource implements ChatSource {
  private handlers = new Set<(msg: ChatMessage) => void>();
  private fillerTimer: NodeJS.Timeout | null = null;
  private fillerTick = 0;

  constructor(private readonly deps: SimulatedChatSourceDeps = {}) {}

  /** Which source this one is standing in for. Reporting only; no goof can reach it. */
  identity(): ChatSourceIdentity {
    return this.deps.source ?? REHEARSAL_SOURCE;
  }

  isFilling(): boolean {
    return this.fillerTimer !== null;
  }

  onMessage(handler: (msg: ChatMessage) => void): Unsubscribe {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async sendMessage(text: string): Promise<void> {
    console.log(`[dry-mode chat] streamer says: ${text}`);
  }

  /**
   * Put one message in front of every goof on simulated chat. Used by the panel's compose box
   * and by `TakePlayer` for a take's scripted `say()` steps.
   *
   * The identity is synthesised from the login, so the same `userLogin` is the same viewer
   * every time — which is what a pool dedupe and a per-speaker avatar binding both assume.
   */
  inject(userLogin: string, text: string): void {
    this.emit({ userId: `sim-${userLogin}`, userLogin, displayName: userLogin }, text);
  }

  /** Start the ambient trickle. Idempotent — restarting resets the line sequence. */
  startFiller(): void {
    this.stopFiller();
    this.fillerTick = 0;
    this.fillerTimer = setInterval(() => this.emitFiller(), FILLER_INTERVAL_MS);
    // Don't hold the process open on filler nobody stopped.
    this.fillerTimer.unref?.();
  }

  stopFiller(): void {
    if (this.fillerTimer) clearInterval(this.fillerTimer);
    this.fillerTimer = null;
  }

  /* ------------------------------------------------------------------------------------ */

  private emitFiller(): void {
    const who = CAST[this.fillerTick % CAST.length];
    const line = FILLER_LINES[this.fillerTick % FILLER_LINES.length];
    this.fillerTick += 1;
    this.emit(who, line);
  }

  private emit(who: CastMember, text: string): void {
    const msg: ChatMessage = {
      id: randomUUID(),
      userId: who.userId,
      userLogin: who.userLogin,
      displayName: who.displayName,
      text,
      timestamp: new Date().toISOString(),
      source: this.identity(),
    };
    for (const handler of this.handlers) handler(msg);
  }
}

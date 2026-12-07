import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  ChatSource,
  ChatSourceIdentity,
  Unsubscribe,
} from "@goofs/goof-sdk";

/** Use `REHEARSAL_SOURCE` only when no live provider is impersonated; otherwise pass the impersonated source's identity. */
export const REHEARSAL_SOURCE: ChatSourceIdentity = { id: "rehearsal", label: "Rehearsal" };

/** One fabricated viewer. Stable for the life of the source — see `CAST`. */
export interface CastMember {
  userId: string;
  userLogin: string;
  displayName: string;
}

/**
 * `userId` must be stable per viewer: pools dedupe on it and avatars bind per speaker.
 * Filler draws from `CAST`; one login must always mean one viewer.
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
 * Filler stays canned; a model call for plausible filler buys nothing.
 * Filler lines never contain a command — pool joining is a take's job.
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
  /** Set `source` to the live source being impersonated; a rehearsal that names itself as a simulator is detectable. */
  source?: ChatSourceIdentity;
}

/**
 * Messages must be indistinguishable from the live channel.
 * Takes (rehearsed goof behaviour) reach this source only through `inject`.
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

  /** The id is derived from `userLogin`: the same login must mean the same viewer for pool dedupe and avatar binding. */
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

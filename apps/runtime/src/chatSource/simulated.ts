import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  ChatSource,
  ChatSourceIdentity,
  Unsubscribe,
} from "@goofs/goof-sdk";
import type { LlmProvider } from "@goofs/llm";
import { z } from "zod";

/**
 * The fallback identity: a simulator standing in for nothing in particular.
 *
 * Only right when no live provider is being impersonated. `index.ts` passes the identity of the
 * source dry-mode replaces instead, so a goof cannot tell rehearsal from the real thing.
 */
export const REHEARSAL_SOURCE: ChatSourceIdentity = { id: "rehearsal", label: "Rehearsal" };

/** One fabricated viewer. Stable for the life of the source — see `CAST`. */
export interface CastMember {
  userId: string;
  userLogin: string;
  displayName: string;
}

/**
 * The rehearsal cast: a fixed set of viewers with stable ids.
 *
 * Stable identity is the property that matters, and it is why this is a cast rather than a
 * bag of names. Pools are keyed by `userId` and dedupe on it, `SpeakingAvatar` binds per
 * speaker, and the spotlight goof picks one viewer and keeps talking about them — all of which
 * are meaningless if `pixel_pat` is a different person every time they type. A rehearsal whose
 * viewers have no continuity tests none of the code that assumes viewers do.
 *
 * Twelve, because the spotlight goof is the case this has to serve and picking one viewer out
 * of three proves very little about a pool.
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
 * Last-resort lines, for when `generateObject` throws.
 *
 * `index.ts` now hands this source the fixture provider unconditionally (see the note on
 * `SimulatedChatSourceDeps.llm`), and the fixture is in-process and does not fail — so in
 * practice these are unreachable today. They stay as the honest fallback for any throw the
 * call can still produce (an unparseable answer, a schema mismatch) so a rehearsal degrades
 * to canned chat rather than stalling. This has not been the no-credentials path since the
 * old `isLlmConfigured()` branch was removed — a vendor check had no business in a chat
 * source.
 */
const CANNED_LINES = [
  "!play",
  "let's gooo",
  "PogChamp",
  "wait what just happened",
  "this stream is so good",
  "F",
  "no way",
];

/** Generated per call, so one vendor round-trip supplies many messages. See `refill`. */
const BATCH_SIZE = 8;

export interface SimulatedChatSourceDeps {
  /**
   * Which source this one is standing in for — that is, *who this source is pretending to be*.
   *
   * Configurable rather than fixed, because a goof can now see which source a message came
   * from, and a rehearsal that announced itself as a simulator would be a way for a goof to
   * detect it is being rehearsed. Dry-mode's whole premise is that it cannot. So the runtime
   * hands this the identity of whatever the simulator is standing in for.
   *
   * It also has to be settable per source for the case this field exists to serve: rehearsing a
   * versus goof needs two simulated sources with two identities, since a streamer will not
   * multi-stream to two live platforms just to test one.
   */
  source?: ChatSourceIdentity;
  /**
   * Passed in, never imported — the same rule every other capability follows.
   *
   * `index.ts` always hands this the fixture, even on a deployment with a vendor key set for
   * goof creation. Auto-chatter runs on a bare interval for as long as the runtime is up, so a
   * paid vendor here turns "left the rehearsal on" into unbounded spend. The fixture keeps a
   * rehearsal runnable on a fresh checkout *and* free on a configured one; goof generation is
   * the only path that may reach the real vendor.
   */
  llm: LlmProvider;
  /**
   * The pool commands currently registered across every running goof, read live rather than
   * captured.
   *
   * This is what turns rehearsal from puppetry into a rehearsal. The spotlight goof needs a
   * populated pool before it does anything at all, and without this the only way to get one is
   * to type `!play` twelve times under twelve names by hand. Read live because a goof
   * registers its pools during `start()`, which happens after this source is constructed.
   *
   * The platform already knows these — `PoolRegistry.snapshot()` is keyed by command — so
   * nothing new has to be declared by a goof to make this work.
   */
  poolCommands?: () => readonly string[];
}

export interface AutoChatterOptions {
  /** What the rehearsal is about. Shapes the generated lines; never seen by a goof. */
  description: string;
  /** Across the whole cast, not per viewer. */
  messagesPerMinute?: number;
}

/**
 * Dry-mode chat: a fabricated audience, not a fake message box.
 *
 * The goof code never sees this vs. `TwitchChatSource` — same `onMessage`/`sendMessage` shape,
 * same normalized `ChatMessage`, same source identity. Three things it can do:
 *
 * - **Manual injection**, driven from the control panel, for saying one specific thing.
 * - **Auto-chatter**, which runs the cast at a configurable rate and has them opt into the
 *   goof's own pool commands, so a pool-based goof reaches a testable state on its own.
 * - **Bursts**, which fire many messages at once. That is the only way anything in this repo
 *   ever exercises the three mitigations the Implementation Plan calls for under load —
 *   frame-rate-coalesced state pushes, the TTS channel budget, and newest-first drop. At a
 *   steady handful of messages per minute none of them ever engage.
 */
export class SimulatedChatSource implements ChatSource {
  private handlers = new Set<(msg: ChatMessage) => void>();
  private autoTimer: NodeJS.Timeout | null = null;
  private options: AutoChatterOptions | null = null;

  /** Generated lines waiting to be sent, so one vendor call feeds `BATCH_SIZE` messages. */
  private buffer: string[] = [];
  private refilling: Promise<void> | null = null;

  /**
   * Which cast member has already opted into which pool, so the same viewer does not spend the
   * whole rehearsal typing `!play`. `PoolRegistry` dedupes by `userId` anyway, so this is about
   * the traffic looking like chat rather than about correctness.
   */
  private joined = new Set<string>();

  /**
   * Bumped per generated line and mixed into the prompt.
   *
   * Without it every tick would send the identical prompt, and the fixture provider — which is
   * deterministic *by prompt*, deliberately — would return the same sentence forever. With it,
   * a rehearsal is a reproducible *sequence*: restart the chatter and the same lines come back
   * in the same order, which is what makes "it broke when chat said that" a thing you can
   * chase rather than a thing you saw once.
   */
  private tick = 0;

  constructor(private readonly deps: SimulatedChatSourceDeps) {}

  /** Which source this one is standing in for. Reporting only; no goof can reach it. */
  identity(): ChatSourceIdentity {
    return this.deps.source ?? REHEARSAL_SOURCE;
  }

  /** The fabricated viewers, so the panel can show who is in the room. */
  cast(): readonly CastMember[] {
    return CAST;
  }

  isAutoChattering(): boolean {
    return this.autoTimer !== null;
  }

  onMessage(handler: (msg: ChatMessage) => void): Unsubscribe {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async sendMessage(text: string): Promise<void> {
    console.log(`[dry-mode chat] streamer says: ${text}`);
  }

  /** Called from the control panel's simulated-chat injection. */
  inject(userLogin: string, text: string): void {
    this.emit({ userId: `sim-${userLogin}`, userLogin, displayName: userLogin }, text);
  }

  /**
   * Runs the cast until stopped. Restarting resets the sequence, which is what makes a
   * rehearsal repeatable.
   */
  startAutoChatter(options: AutoChatterOptions): void {
    this.stopAutoChatter();
    this.options = options;
    this.tick = 0;
    this.buffer = [];
    this.joined.clear();

    const perMinute = Math.max(1, options.messagesPerMinute ?? 10);
    this.autoTimer = setInterval(() => this.step(), Math.round(60_000 / perMinute));
    // Don't hold the process open on a rehearsal nobody stopped.
    this.autoTimer.unref?.();

    void this.refill();
  }

  stopAutoChatter(): void {
    if (this.autoTimer) clearInterval(this.autoTimer);
    this.autoTimer = null;
    this.options = null;
  }

  /**
   * Fires `count` messages as fast as the event loop allows.
   *
   * Synchronous and unthrottled on purpose: this models `!play` landing in front of ten
   * thousand people, which is the load shape the plan says to design for and the only one
   * under which the coalescing and drop policies do anything at all. Buffered lines are used
   * if there are any, and canned ones if not — a burst that had to wait for a vendor would be
   * measuring the vendor rather than us.
   */
  burst(count: number, options?: { command?: string }): void {
    const size = Math.max(1, Math.min(count, 500));
    for (let i = 0; i < size; i++) {
      const who = CAST[i % CAST.length];
      const text =
        options?.command ?? this.buffer.shift() ?? CANNED_LINES[i % CANNED_LINES.length];
      this.emit(who, text);
    }
    if (this.autoTimer) void this.refill();
  }

  /* ------------------------------------------------------------------------------------ */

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

  /**
   * One message from one viewer: either an opt-in, or something to say.
   *
   * Joins are preferred while any remain, because a goof waiting on a pool has nothing to show
   * until people are in it, and a rehearsal that spends its first two minutes on small talk
   * looks broken.
   */
  private step(): void {
    const join = this.nextJoin();
    if (join) {
      this.joined.add(`${join.command}:${join.who.userId}`);
      this.emit(join.who, join.command);
      return;
    }

    const who = CAST[this.tick % CAST.length];
    const line = this.buffer.shift();
    this.tick += 1;

    if (line === undefined) {
      // A refill already in flight means the *first* batch has not landed yet, so stay quiet
      // for this tick and let it. Emitting a canned line here instead would make the opening
      // of every rehearsal a race between the interval and the vendor — which would quietly
      // undo the reproducibility this class claims, since whether line one is generated or
      // canned would depend on how loaded the machine was.
      if (this.refilling) {
        this.tick -= 1;
        return;
      }
      // Nothing in flight and nothing buffered means the last refill failed. Say something
      // canned rather than going silent, and try again for next time.
      this.emit(who, CANNED_LINES[this.tick % CANNED_LINES.length]);
      void this.refill();
      return;
    }

    this.emit(who, line);
    if (this.buffer.length <= 2) void this.refill();
  }

  private nextJoin(): { who: CastMember; command: string } | null {
    for (const command of this.deps.poolCommands?.() ?? []) {
      const who = CAST.find((member) => !this.joined.has(`${command}:${member.userId}`));
      if (who) return { who, command };
    }
    return null;
  }

  /**
   * One provider round-trip per `BATCH_SIZE` messages, not one per message.
   *
   * The provider here is always the fixture now (see `SimulatedChatSourceDeps.llm`), so this
   * is no longer about spend — it is about the rehearsal harness having the same call shape as
   * the live path the Implementation Plan's scaling note describes ("collect 3-5s, make one
   * call, and cost stays flat in viewer count"). It also kept the old vendor-backed rehearsal
   * from being a per-message call at ten a minute; that hazard is gone with the vendor, but a
   * batched call is still the right shape to rehearse.
   */
  private refill(): Promise<void> {
    if (this.refilling) return this.refilling;
    const options = this.options;
    if (!options) return Promise.resolve();

    this.refilling = (async () => {
      try {
        const { object } = await this.deps.llm.generateObject({
          system:
            "You generate plausible Twitch chat for dry-mode testing of a streamer's interactive goof. " +
            "Each message is under 12 words, casual chat tone, and they should not all react to the same thing.",
          prompt:
            `The goof being tested: ${options.description}\n\n` +
            `Generate ${BATCH_SIZE} chat messages real viewers might send while this goof is running.\n` +
            // Part of the prompt so the fixture's per-prompt determinism yields a varying
            // *sequence* rather than one sentence repeated forever.
            `Batch #${this.tick}.`,
          schema: z.object({ messages: z.array(z.string()).min(BATCH_SIZE) }),
        });
        this.buffer.push(...object.messages);
      } catch (err) {
        console.warn("[dry-mode chat] line generation failed, using canned lines:", err);
        this.buffer.push(...CANNED_LINES);
      } finally {
        this.refilling = null;
      }
    })();

    return this.refilling;
  }
}

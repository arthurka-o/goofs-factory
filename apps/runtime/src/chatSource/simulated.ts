import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  ChatSource,
  ChatSourceIdentity,
  Unsubscribe,
} from "@goofs/goof-sdk";
import { isLlmConfigured, llmGenerateObject } from "@goofs/llm";
import { z } from "zod";

const CANNED_CHATTERS = [
  "pixel_pat",
  "goblin_mode_greg",
  "queue_of_hearts",
  "not_a_bot_2000",
  "lurker_larry",
  "chat_is_this_real",
];

const CANNED_LINES = [
  "!play",
  "let's gooo",
  "PogChamp",
  "wait what just happened",
  "this stream is so good",
  "F",
  "no way",
];

/**
 * The fallback identity: a simulator standing in for nothing in particular.
 *
 * Only right when no live provider is being impersonated. `index.ts` passes the identity of the
 * source dry-mode replaces instead, so a goof cannot tell rehearsal from the real thing.
 */
export const REHEARSAL_SOURCE: ChatSourceIdentity = { id: "rehearsal", label: "Rehearsal" };

/**
 * Dry-mode chat, per Implementation Plan's "ChatSource interface with two implementations."
 * The goof code never sees this vs. TwitchChatSource — same onMessage/sendMessage shape.
 * Supports manual injection (control panel action) and an optional LLM-driven auto-chatter
 * that's goof-description-aware (Main Draft.md: "LLM ... should be prompt-aware of this goof
 * so simulated chat is plausible"), falling back to canned lines when no LLM key is set so
 * dry-mode still works with zero external creds.
 */
export class SimulatedChatSource implements ChatSource {
  private handlers = new Set<(msg: ChatMessage) => void>();
  private autoTimer: NodeJS.Timeout | null = null;

  /**
   * The identity stamped on injected messages — that is, *who this source is pretending to be*.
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
  constructor(private readonly source: ChatSourceIdentity = REHEARSAL_SOURCE) {}

  /** Which source this one is standing in for. Reporting only; no goof can reach it. */
  identity(): ChatSourceIdentity {
    return this.source;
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
    const msg: ChatMessage = {
      id: randomUUID(),
      userId: `sim-${userLogin}`,
      userLogin,
      displayName: userLogin,
      text,
      timestamp: new Date().toISOString(),
      source: this.source,
    };
    for (const handler of this.handlers) handler(msg);
  }

  /** Periodically injects plausible chat so a goof can be tested with zero real viewers. */
  startAutoChatter(goofDescription: string, intervalMs = 6000): void {
    this.stopAutoChatter();
    this.autoTimer = setInterval(() => {
      void this.tickAutoChatter(goofDescription);
    }, intervalMs);
  }

  stopAutoChatter(): void {
    if (this.autoTimer) clearInterval(this.autoTimer);
    this.autoTimer = null;
  }

  private async tickAutoChatter(goofDescription: string): Promise<void> {
    const chatter =
      CANNED_CHATTERS[Math.floor(Math.random() * CANNED_CHATTERS.length)];

    if (!isLlmConfigured()) {
      const line =
        CANNED_LINES[Math.floor(Math.random() * CANNED_LINES.length)];
      this.inject(chatter, line);
      return;
    }

    try {
      // Usage is returned and deliberately dropped here: this call belongs to the
      // *rehearsal harness*, not to any one goof, so there is no instance to attribute it to
      // and metering it against whichever goof happens to be open would overstate that goof's
      // cost. Platform-level spend wants its own attribution; M5 owns dry-mode.
      const { object } = await llmGenerateObject({
        system:
          "You generate one plausible, short Twitch chat message for dry-mode testing of a streamer's interactive goof. Keep it under 12 words, casual chat tone.",
        prompt: `The goof being tested: ${goofDescription}\n\nGenerate one chat message a real viewer might send while this goof is running.`,
        schema: z.object({ message: z.string() }),
      });
      this.inject(chatter, object.message);
    } catch (err) {
      console.warn("[dry-mode chat] auto-chatter LLM call failed, using canned line:", err);
      const line =
        CANNED_LINES[Math.floor(Math.random() * CANNED_LINES.length)];
      this.inject(chatter, line);
    }
  }
}

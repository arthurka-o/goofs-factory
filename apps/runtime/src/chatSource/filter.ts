import type { ChatMessage, ChatSource, Unsubscribe } from "@goofs/goof-sdk";

/**
 * The seam where chat content policy is applied — and today it applies none.
 *
 * Architecture.md requires filtering to be a property of the chat primitive, applied once on
 * ingestion, so that *every* goof reading chat gets filtered input rather than only the ones
 * that speak it aloud. The reason it belongs here rather than in generated code is that a goof
 * must not be able to opt out and an LLM writing the seventh goof must not be able to forget.
 *
 * What exists now is the placement of that rule, not the rule. Twitch already drops the worst
 * of it channel-side, so a pass-through is an acceptable first implementation while the real
 * policy — configured per instance, since a streamer knows their channel and their platform's
 * rules better than we do — is still unbuilt. Landing the seam first is what keeps that later
 * work a change to one function instead of a search through every consumer of chat.
 *
 * This is a *content* concern, and entirely separate from the escaping rules in the security
 * model: React escaping renders a slur harmlessly and still puts it on stream.
 */

/**
 * Returns the message to deliver, or `null` to drop it.
 *
 * Both outcomes are here deliberately. A policy that can only drop cannot mask a word in an
 * otherwise fine message, and one that can only rewrite cannot refuse a message outright —
 * real policies need both, and widening this signature later means revisiting every filter
 * ever written.
 */
export type ChatFilter = (msg: ChatMessage) => ChatMessage | null;

/** The only policy that exists today. Named, so what is happening is legible at the call site. */
export const allowAllMessages: ChatFilter = (msg) => msg;

/**
 * The filter bound to one instance's chat.
 *
 * Per instance rather than per process because policy is instance config, which is also why
 * this takes an id it currently ignores: the argument is the thing that will read the
 * streamer's configured policy off the instance row, and having the call sites already pass it
 * means adding that column changes this function and nothing else.
 */
export function resolveChatFilter(_instanceId: string): ChatFilter {
  return allowAllMessages;
}

/**
 * Wraps a `ChatSource` so every message crosses the filter before any subscriber sees it.
 *
 * A decorator rather than a method on `ChatSourceRouter`: the router is one per process and
 * policy is one per instance, so the two cannot be the same object. Wrapping the router keeps
 * the guarantee that matters — every provider is filtered by construction, including simulated
 * chat and whatever platform is implemented next, rather than each one remembering to be.
 *
 * Both of an instance's chat consumers go through here, since the goof's `chat.onMessage` and
 * the viewer pool's join command are both fed from the one source handed to its context.
 */
export class FilteredChatSource implements ChatSource {
  constructor(
    private readonly source: ChatSource,
    private readonly filter: ChatFilter
  ) {}

  onMessage(handler: (msg: ChatMessage) => void): Unsubscribe {
    return this.source.onMessage((msg) => {
      const allowed = this.filter(msg);
      if (allowed !== null) handler(allowed);
    });
  }

  /**
   * Outbound, and deliberately unfiltered: this is the goof's own text, not a viewer's, and
   * the hazard this seam exists for is viewer input reaching a live audience.
   */
  sendMessage(text: string): Promise<void> {
    return this.source.sendMessage(text);
  }
}

import type { ChatMessage, ChatSource, Unsubscribe } from "@goofs/goof-sdk";

/** Escaping is not filtering: React renders a slur harmlessly and still puts it on stream. */
export type ChatFilter = (msg: ChatMessage) => ChatMessage | null;

/** The only policy that exists today. Named, so what is happening is legible at the call site. */
export const allowAllMessages: ChatFilter = (msg) => msg;

/** Policy is per instance, not per process: never share or cache one filter across instances. */
export function resolveChatFilter(_instanceId: string): ChatFilter {
  return allowAllMessages;
}

/** Every chat provider must be wrapped in FilteredChatSource; an unwrapped source reaches subscribers unfiltered. */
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

import type { ChatMessage, ChatSource, Unsubscribe } from "@goofs/goof-sdk";
import type { ChatMode } from "@goofs/types";

/**
 * A goof calls `chat.onMessage()` once at startup and expects to keep receiving messages for
 * as long as it runs — but dry/live mode can toggle mid-session from the control panel. This
 * router is the ChatSource actually handed to every goof context; it forwards to whichever
 * concrete source (simulated or Twitch) is currently active, so swapping mode never restarts
 * a goof or moves its handler registrations.
 */
export class ChatSourceRouter implements ChatSource {
  private handlers = new Set<(msg: ChatMessage) => void>();
  private active: ChatSource;
  private unsubscribeActive: Unsubscribe | null = null;
  private activeMode: ChatMode;

  constructor(initial: ChatSource, mode: ChatMode = "dry") {
    this.active = initial;
    this.activeMode = mode;
    this.unsubscribeActive = this.active.onMessage((msg) => this.fanOut(msg));
  }

  setActive(source: ChatSource, mode: ChatMode): void {
    this.unsubscribeActive?.();
    this.active = source;
    this.activeMode = mode;
    this.unsubscribeActive = this.active.onMessage((msg) => this.fanOut(msg));
  }

  /** Reporting only. A goof cannot see this, and must never be able to branch on it. */
  mode(): ChatMode {
    return this.activeMode;
  }

  onMessage(handler: (msg: ChatMessage) => void): Unsubscribe {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  sendMessage(text: string): Promise<void> {
    return this.active.sendMessage(text);
  }

  private fanOut(msg: ChatMessage): void {
    for (const handler of this.handlers) handler(msg);
  }
}

import type { ChatMessage, ChatSource, Unsubscribe } from "@goofs/goof-sdk";
import type { ChatMode } from "@goofs/types";

/** One router per goof instance, not per process; two goofs can be on different chat sources at once. */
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

  /** Call dispose() when the instance is evicted (delete, repin, shutdown); the router's subscription to the shared source leaks otherwise. */
  dispose(): void {
    this.unsubscribeActive?.();
    this.unsubscribeActive = null;
    this.handlers.clear();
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

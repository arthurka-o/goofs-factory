import type { ChatMessage, ChatSource, Unsubscribe } from "@goofs/goof-sdk";
import type { ChatMode } from "@goofs/types";

/**
 * A goof calls `chat.onMessage()` once at startup and expects to keep receiving messages for
 * as long as it runs — but its chat source can toggle mid-session from the control panel. This
 * router is the ChatSource actually handed to a goof context; it forwards to whichever concrete
 * source (simulated or the real platform) is currently active, so swapping never restarts a
 * goof or moves its handler registrations.
 *
 * **One per instance**, not one per process: two goofs can be on different chat sources at the
 * same time — one on air reading the real channel while another is rehearsed against the cast.
 * The concrete sources are shared (there is one simulated cast and one platform connection);
 * each instance's router picks which it is wired to.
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

  /**
   * Release this router's subscription to its active source. Called when the instance is
   * evicted (delete, repin, shutdown) — the goof's own handlers are already gone with its
   * context, but the router's fan-out subscription on the shared source would otherwise leak.
   */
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

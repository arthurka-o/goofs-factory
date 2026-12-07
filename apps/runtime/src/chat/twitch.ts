import { ApiClient, ChatMessageDroppedError } from "@twurple/api";
import { EventSubWsListener } from "@twurple/eventsub-ws";
import type { ChatMessage, ChatSource, Unsubscribe } from "@goofs/goof-sdk";
import {
  SUBSCRIPTION_TIMEOUT_MS,
  TWITCH_SOURCE,
  type TwitchAuthSession,
} from "@goofs/twitch/real";

/**
 * TWITCH_SOURCE is data, not contract vocabulary: group by it and render the label, never compare it to a literal.
 * Comparing it to a literal breaks every other platform.
 */
export { TWITCH_SOURCE };

/**
 * Derived rather than imported: the class lives in `@twurple/eventsub-base`, which is a
 * transitive dependency of the ws listener and not something this app should depend on directly.
 */
type ChatSubscription = ReturnType<EventSubWsListener["onChannelChatMessage"]>;

/** Likewise derived: what unbinding one of the listener's event bindings needs. */
type EventListener = ReturnType<EventSubWsListener["onSubscriptionCreateSuccess"]>;

export class TwitchChatSource implements ChatSource {
  private handlers = new Set<(msg: ChatMessage) => void>();
  private apiClient: ApiClient | null = null;
  private listener: EventSubWsListener | null = null;
  private broadcasterUserId: string | null = null;
  /**
   * True only after Twitch confirms the chat subscription; cleared by `disconnect()` and by any chat-stopped event.
   * New failure paths must clear it, or `connect()` skips a real reconnect.
   */
  private confirmed = false;

  /**
   * Shared with the Twitch platform source: one `RefreshingAuthProvider` per streamer.
   * Never create a second — the two would race persisting Twitch's rotated refresh token.
   */
  constructor(private authSession: TwitchAuthSession) {}

  async connect(): Promise<void> {
    if (this.confirmed && this.listener) return;

    // `disconnect()` runs first: connecting twice without it leaves the old listener running, so every chat message is delivered twice — and counted twice by polls.
    this.disconnect();

    // `ensure()` refreshes the token (`expiresIn: 0`), persists the rotated pair and returns a shared Helix client; it throws on a missing or invalid token.
    const session = await this.authSession.ensure();
    this.apiClient = session.apiClient;
    this.broadcasterUserId = session.broadcasterUserId;

    const listener = new EventSubWsListener({ apiClient: this.apiClient });
    this.listener = listener;

    listener.onUserSocketConnect(() => {
      console.log(`[twitch] socket connected for ${session.twitchLogin ?? session.broadcasterUserId}`);
    });
    listener.onUserSocketDisconnect((_userId, error) => {
      // Twurple's silent re-subscribe is not trusted: clear `confirmed` so a fresh `connect()` re-confirms before live chat is routed.
      this.confirmed = false;
      console.warn(`[twitch] socket disconnected${error ? `: ${error.message}` : ""}`);
    });
    listener.onRevoke((subscription, status) => {
      this.confirmed = false;
      console.error(
        `[twitch] subscription ${subscription.id} revoked by Twitch (${status}) — ` +
          `chat has stopped arriving; reconnect Twitch to restore it`
      );
    });
    listener.onSubscriptionCreateFailure((subscription, error) => {
      this.confirmed = false;
      console.error(`[twitch] subscription ${subscription.id} failed: ${error.message}`);
    });

    listener.start();

    const subscription = listener.onChannelChatMessage(
      session.broadcasterUserId,
      session.broadcasterUserId,
      (event) => {
        const msg: ChatMessage = {
          id: event.messageId,
          userId: event.chatterId,
          userLogin: event.chatterName,
          displayName: event.chatterDisplayName,
          text: event.messageText,
          timestamp: new Date().toISOString(),
          source: TWITCH_SOURCE,
        };
        for (const handler of this.handlers) handler(msg);
      }
    );

    // `connect()` resolves only after Twitch confirms the subscription; a missing scope or revoked authorization fails here, not silently later.
    try {
      await this.awaitSubscription(listener, subscription);
      this.confirmed = true;
    } catch (error) {
      // On a rejected connect the listener must be stopped: the caller stays in dry-mode, so nothing else stops it and it keeps reconnecting with unusable credentials.
      this.disconnect();
      throw error;
    }
  }

  /** Resolves once Twitch confirms the subscription; rejects with the reason it did not. */
  private awaitSubscription(
    listener: EventSubWsListener,
    subscription: ChatSubscription
  ): Promise<void> {
    if (subscription.verified) return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      // Declared before the handlers that close over them: a handler firing before its `const` is initialized would throw a ReferenceError.
      let success: EventListener | undefined;
      let failure: EventListener | undefined;
      let timer: NodeJS.Timeout | undefined;

      const settle = (outcome: () => void) => {
        clearTimeout(timer);
        success?.unbind();
        failure?.unbind();
        outcome();
      };

      success = listener.onSubscriptionCreateSuccess((created) => {
        if (created === subscription) settle(resolve);
      });

      failure = listener.onSubscriptionCreateFailure((created, error) => {
        if (created !== subscription) return;
        settle(() =>
          reject(
            new Error(
              `Twitch refused the chat subscription: ${error.message}. The usual cause is a ` +
                `token missing user:read:chat / user:write:chat — reconnect Twitch to re-grant.`
            )
          )
        );
      });

      timer = setTimeout(() => {
        settle(() =>
          reject(
            new Error(
              `Twitch did not confirm the chat subscription within ` +
                `${SUBSCRIPTION_TIMEOUT_MS / 1000}s — treating live chat as unavailable`
            )
          )
        );
      }, SUBSCRIPTION_TIMEOUT_MS);
    });
  }

  onMessage(handler: (msg: ChatMessage) => void): Unsubscribe {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async sendMessage(text: string): Promise<void> {
    if (!this.apiClient || !this.broadcasterUserId) {
      throw new Error("TwitchChatSource not connected");
    }
    try {
      await this.apiClient.chat.sendChatMessage(this.broadcasterUserId, text);
    } catch (error) {
      // Twitch can accept a message and drop it (AutoMod, channel restriction, duplicate text).
      // Surface it as an error — a dropped line is otherwise indistinguishable from a sent one.
      if (error instanceof ChatMessageDroppedError) {
        throw new Error(`Twitch dropped the message (${error.code ?? "no reason given"})`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  disconnect(): void {
    this.confirmed = false;
    this.listener?.stop();
    // Cleared so a later `connect()` cannot half-reuse a dead session: `sendMessage` would
    // otherwise keep an ApiClient whose socket is gone and fail as an auth error.
    this.listener = null;
    this.apiClient = null;
    this.broadcasterUserId = null;
  }
}

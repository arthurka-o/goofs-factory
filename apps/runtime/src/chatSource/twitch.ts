import { ApiClient, ChatMessageDroppedError } from "@twurple/api";
import { EventSubWsListener } from "@twurple/eventsub-ws";
import type {
  ChatMessage,
  ChatSource,
  ChatSourceIdentity,
  Unsubscribe,
} from "@goofs/goof-sdk";
import type { TwitchAuthSession } from "@goofs/twitch/real";

/**
 * This provider's identity, stamped on every message it delivers.
 *
 * The one place the string "twitch" is allowed to be a *value* a goof can see. It is data, not
 * vocabulary in the contract: a goof groups by it and renders the label, and the moment it
 * matches it against a literal it stops working on every other platform.
 */
export const TWITCH_SOURCE: ChatSourceIdentity = { id: "twitch", label: "Twitch" };

/**
 * The full Twitch OAuth roadmap requested at sign-in — chat plus the stream-event scopes
 * `goof.twitch` needs — lives in `@goofs/twitch`, which both this source and the platform
 * source read. `apps/web`'s connect route holds its own copy because the two apps deploy
 * separately; `twitch-probe` diffs the granted scopes against this list, so drift is *detected*
 * at the point it would otherwise cost a stream.
 *
 * This source itself only *uses* `user:read:chat` + `user:write:chat`; the rest are granted at
 * the same authorize step so a goof that reads raids or subs needs no re-auth later.
 */
export { TWITCH_SCOPES } from "@goofs/twitch/scopes";

/**
 * Derived rather than imported: the class lives in `@twurple/eventsub-base`, which is a
 * transitive dependency of the ws listener and not something this app should depend on directly.
 */
type ChatSubscription = ReturnType<EventSubWsListener["onChannelChatMessage"]>;

/** Likewise derived: what unbinding one of the listener's event bindings needs. */
type EventListener = ReturnType<EventSubWsListener["onSubscriptionCreateSuccess"]>;

/** A subscription Twitch never confirms is indistinguishable from a channel nobody spoke in. */
const SUBSCRIPTION_TIMEOUT_MS = 15_000;

/**
 * Real Twitch chat over Twurple's EventSub WebSocket — IRC/tmi.js is on Twitch's deprecation
 * path, so EventSub is the only forward-looking transport (Implementation Plan).
 */
export class TwitchChatSource implements ChatSource {
  private handlers = new Set<(msg: ChatMessage) => void>();
  private apiClient: ApiClient | null = null;
  private listener: EventSubWsListener | null = null;
  private broadcasterUserId: string | null = null;
  /**
   * Set once Twitch has confirmed the chat subscription, cleared by `disconnect()` and by every
   * transport event that means chat has stopped arriving (socket drop, revoke, subscription
   * failure). It is the gate for `connect()`'s fast path: a switch back to live while this is
   * still true is a no-op, so test→live→test while rehearsing no longer pays a token refresh, a
   * websocket handshake and a subscription round-trip each time — nor does a second instance
   * going live tear down the socket the first one is reading.
   */
  private confirmed = false;

  /**
   * `authSession` is shared with the Twitch *platform* source — one `RefreshingAuthProvider`
   * per streamer, so the two do not race each other persisting Twitch's rotated refresh token.
   * See {@link TwitchAuthSession}.
   */
  constructor(private authSession: TwitchAuthSession) {}

  async connect(): Promise<void> {
    // Already connected and confirmed: the caller (an instance switching to live chat) just
    // wants a working subscription, and there is one. Rebuilding it here is what made the
    // Live-chat switch feel slow — every toggle re-ran the whole handshake even when nothing
    // had changed. Any path that means chat has actually stopped clears `confirmed`, so a real
    // reconnect still falls through.
    if (this.confirmed && this.listener) return;

    // Connecting twice without an intervening disconnect used to leave the first listener
    // running, and every chat message was then delivered to every goof twice — as two viewers
    // saying the same thing, which a poll or a vote counts rather than de-duplicates.
    this.disconnect();

    // The shared session refreshes the token once (`expiresIn: 0`), persists the rotated pair,
    // and hands back a Helix client both Twitch sources use — see `TwitchAuthSession`. A
    // missing/invalid token throws here, exactly as the inline handshake used to.
    const session = await this.authSession.ensure();
    this.apiClient = session.apiClient;
    this.broadcasterUserId = session.broadcasterUserId;

    const listener = new EventSubWsListener({ apiClient: this.apiClient });
    this.listener = listener;

    // Everything below this line is about one failure mode: EventSub reporting trouble on a
    // channel that simply looks quiet. A dead subscription and an idle chat are the same
    // observation from the goof's side, so the transport has to say so itself.
    listener.onUserSocketConnect(() => {
      console.log(`[twitch] socket connected for ${session.twitchLogin ?? session.broadcasterUserId}`);
    });
    listener.onUserSocketDisconnect((_userId, error) => {
      // Twurple reconnects on its own; this is here so the gap is visible in the log. Drop the
      // fast path until a fresh `connect()` re-confirms — Twurple's silent re-subscribe is
      // likely but not something to route live chat on.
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

    // `connect()` resolving used to mean "a websocket was opened", not "chat will arrive". A
    // missing scope or a revoked authorization failed *after* the swap to live, so the panel
    // showed live chat while the goof received nothing for the rest of the stream. Waiting for
    // Twitch to confirm the subscription is what makes going live either work or say why.
    try {
      await this.awaitSubscription(listener, subscription);
      this.confirmed = true;
    } catch (error) {
      // A listener left running behind a rejected connect is a socket nobody owns: the caller
      // stays in dry-mode, so nothing will ever stop it, and its reconnect attempts go on
      // logging against credentials we have just reported as unusable.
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
      // Declared before the handlers that close over them. Twurple emits these from a settled
      // API promise so none can fire during registration today, but a handler that reaches a
      // `const` declared below it is one upstream change away from a ReferenceError in the
      // path whose whole job is reporting failures clearly.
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
      // Twitch accepts the call and drops the message — AutoMod, a channel-wide restriction,
      // duplicate text. Reported rather than swallowed, because from the goof's side a dropped
      // line and a sent one are otherwise identical, and the streamer is the only one who can
      // tell why their channel refused it.
      if (error instanceof ChatMessageDroppedError) {
        throw new Error(`Twitch dropped the message (${error.code ?? "no reason given"})`);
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

import { RefreshingAuthProvider } from "@twurple/auth";
import { ApiClient, ChatMessageDroppedError } from "@twurple/api";
import { EventSubWsListener } from "@twurple/eventsub-ws";
import type {
  ChatMessage,
  ChatSource,
  ChatSourceIdentity,
  Unsubscribe,
} from "@goofs/goof-sdk";
import { decryptToken, encryptToken, streamers, type Db } from "@goofs/db";
import { eq } from "drizzle-orm";
import { env } from "../env";

/**
 * This provider's identity, stamped on every message it delivers.
 *
 * The one place the string "twitch" is allowed to be a *value* a goof can see. It is data, not
 * vocabulary in the contract: a goof groups by it and renders the label, and the moment it
 * matches it against a literal it stops working on every other platform.
 */
export const TWITCH_SOURCE: ChatSourceIdentity = { id: "twitch", label: "Twitch" };

/**
 * The scopes this source needs, and the reason each one is asked for.
 *
 * `apps/web`'s connect route holds its own copy because the two apps deploy separately and
 * neither can import the other. Rather than pretend that stays in sync, `twitch-probe` reads
 * the scopes actually granted to the stored token and diffs them against this list — drift is
 * *detected* at the point it would otherwise cost a stream, instead of being assumed away.
 */
export const TWITCH_SCOPES = [
  /** Receive `channel.chat.message` over EventSub. Without it no message ever arrives. */
  "user:read:chat",
  /** `sendMessage` — a goof talking back into the channel it is reading. */
  "user:write:chat",
] as const;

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

  constructor(
    private db: Db,
    private streamerId: string
  ) {}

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

    const [row] = await this.db
      .select()
      .from(streamers)
      .where(eq(streamers.id, this.streamerId))
      .limit(1);

    if (!row?.twitchAccessTokenEnc || !row.twitchRefreshTokenEnc || !row.twitchUserId) {
      throw new Error(
        `Streamer ${this.streamerId} has no stored Twitch tokens — sign in with Twitch first`
      );
    }

    const refreshToken = decryptToken(row.twitchRefreshTokenEnc);
    if (!refreshToken) {
      throw new Error(
        `Streamer ${this.streamerId} has no usable Twitch refresh token — sign in again`
      );
    }

    const authProvider = new RefreshingAuthProvider({
      clientId: env.twitchClientId,
      clientSecret: env.twitchClientSecret,
    });

    // Registered before `addUserForToken`, which refreshes and emits synchronously below.
    // Twitch rotates the refresh token on every use, so failing to persist what comes back
    // makes the *stored* one invalid and the next connect unrecoverable without a re-auth.
    authProvider.onRefresh(async (_userId, newTokenData) => {
      if (!newTokenData.refreshToken) return;
      await this.db
        .update(streamers)
        .set({
          twitchAccessTokenEnc: encryptToken(newTokenData.accessToken),
          twitchRefreshTokenEnc: encryptToken(newTokenData.refreshToken),
        })
        .where(eq(streamers.id, this.streamerId));
    });

    /**
     * `expiresIn: 0` deliberately, not `null`.
     *
     * Twurple reads `null` as "this token never expires" (`accessTokenIsExpired` returns
     * `false` when the expiry is unknown), so it would never refresh proactively — chat worked
     * for the ~4 hours a Twitch user token lives and then went silent mid-stream with no error
     * anywhere. `0` marks it already expired, so the refresh happens here at connect, the
     * rotated pair is persisted by the hook above, and the in-memory token from then on carries
     * a real expiry Twurple can keep ahead of. We do not store the expiry ourselves: one
     * refresh per connect is cheaper than a schema column that can disagree with Twitch.
     */
    await authProvider.addUserForToken(
      {
        accessToken: decryptToken(row.twitchAccessTokenEnc),
        refreshToken,
        expiresIn: 0,
        obtainmentTimestamp: 0,
      },
      ["chat"]
    );

    this.apiClient = new ApiClient({ authProvider });
    this.broadcasterUserId = row.twitchUserId;

    const listener = new EventSubWsListener({ apiClient: this.apiClient });
    this.listener = listener;

    // Everything below this line is about one failure mode: EventSub reporting trouble on a
    // channel that simply looks quiet. A dead subscription and an idle chat are the same
    // observation from the goof's side, so the transport has to say so itself.
    listener.onUserSocketConnect(() => {
      console.log(`[twitch] socket connected for ${row.twitchLogin ?? row.twitchUserId}`);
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
      row.twitchUserId,
      row.twitchUserId,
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
                `token missing ${TWITCH_SCOPES.join(" / ")} — reconnect Twitch to re-grant.`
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

import { ApiClient } from "@twurple/api";
import { RefreshingAuthProvider } from "@twurple/auth";
import { EventSubWsListener } from "@twurple/eventsub-ws";
import { eq } from "drizzle-orm";
import { decryptToken, encryptToken, streamers, type Db } from "@goofs/db";
import type {
  ChatSourceIdentity,
  StreamPhase,
  TwitchEvent,
  TwitchSource,
  Unsubscribe,
} from "@goofs/goof-sdk";
import { normalizeTier } from "./normalize";

/** The id is data, not contract vocabulary: match it against a literal and grouping breaks on every other platform. */
export const TWITCH_SOURCE: ChatSourceIdentity = { id: "twitch", label: "Twitch" };

/** `/streams` has no "count changed" event, so the count is polled. ~45s. */
const VIEWER_POLL_MS = 45_000;

/** Twitch never confirms a dead subscription, so the wait must end and report failure rather than hang. */
export const SUBSCRIPTION_TIMEOUT_MS = 15_000;

export interface TwitchAuthSessionDeps {
  db: Db;
  streamerId: string;
  clientId: string;
  clientSecret: string;
}

/** What a resolved Twitch session hands a consumer: a shared Helix client and the channel id. */
export interface TwitchSession {
  apiClient: ApiClient;
  broadcasterUserId: string;
  twitchLogin: string | null;
}

/** One RefreshingAuthProvider per streamer row: Twitch rotates the refresh token on every use, so two providers clobber each other's token and the loser goes stale. */
export class TwitchAuthSession {
  private session: Promise<TwitchSession> | null = null;

  constructor(private readonly deps: TwitchAuthSessionDeps) {}

  ensure(): Promise<TwitchSession> {
    if (!this.session) {
      this.session = this.build();
      // A rejected build must not poison the cache: the usual cause is "streamer has not
      // connected Twitch yet", which a later attempt can succeed at.
      this.session.catch(() => {
        this.session = null;
      });
    }
    return this.session;
  }

  reset(): void {
    this.session = null;
  }

  private async build(): Promise<TwitchSession> {
    const [row] = await this.deps.db
      .select()
      .from(streamers)
      .where(eq(streamers.id, this.deps.streamerId))
      .limit(1);

    if (!row?.twitchAccessTokenEnc || !row.twitchRefreshTokenEnc || !row.twitchUserId) {
      throw new Error(
        `Streamer ${this.deps.streamerId} has no stored Twitch tokens — sign in with Twitch first`
      );
    }

    const refreshToken = decryptToken(row.twitchRefreshTokenEnc);
    if (!refreshToken) {
      throw new Error(
        `Streamer ${this.deps.streamerId} has no usable Twitch refresh token — sign in again`
      );
    }

    const authProvider = new RefreshingAuthProvider({
      clientId: this.deps.clientId,
      clientSecret: this.deps.clientSecret,
    });

    // Twitch rotates the refresh token on every use; failing to persist what comes back makes
    // the stored one invalid and the next connect unrecoverable without a re-auth.
    authProvider.onRefresh(async (_userId, newTokenData) => {
      if (!newTokenData.refreshToken) return;
      await this.deps.db
        .update(streamers)
        .set({
          twitchAccessTokenEnc: encryptToken(newTokenData.accessToken),
          twitchRefreshTokenEnc: encryptToken(newTokenData.refreshToken),
        })
        .where(eq(streamers.id, this.deps.streamerId));
    });

    // `expiresIn: 0` marks the token already expired so Twurple refreshes proactively — see
    // the long comment in the chat source for why `null` silently breaks after ~4 hours.
    await authProvider.addUserForToken(
      {
        accessToken: decryptToken(row.twitchAccessTokenEnc),
        refreshToken,
        expiresIn: 0,
        obtainmentTimestamp: 0,
      },
      ["chat"]
    );

    return {
      apiClient: new ApiClient({ authProvider }),
      broadcasterUserId: row.twitchUserId,
      twitchLogin: row.twitchLogin ?? null,
    };
  }
}

export interface TwitchPlatformSourceDeps {
  /** The shared per-streamer auth/session — see {@link TwitchAuthSession}. */
  authSession: TwitchAuthSession;
}

/** Unlike the chat source, this accepts the confirmation of any subscription it created, including a raid which needs no scope. */
export class TwitchPlatformSource implements TwitchSource {
  private viewerHandlers = new Set<(count: number | null) => void>();
  private eventHandlers = new Set<(event: TwitchEvent) => void>();
  private viewers: number | null = null;
  private status: StreamPhase = "unknown";

  private apiClient: ApiClient | null = null;
  private listener: EventSubWsListener | null = null;
  private broadcasterUserId: string | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private confirmed = false;

  constructor(private readonly deps: TwitchPlatformSourceDeps) {}

  /* --- TwitchSource --- */

  viewerCount(): number | null {
    return this.viewers;
  }

  onViewerCount(handler: (count: number | null) => void): Unsubscribe {
    this.viewerHandlers.add(handler);
    return () => this.viewerHandlers.delete(handler);
  }

  streamStatus(): StreamPhase {
    return this.status;
  }

  onEvent(handler: (event: TwitchEvent) => void): Unsubscribe {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  identity(): ChatSourceIdentity {
    return TWITCH_SOURCE;
  }

  /* --- lifecycle --- */

  async connect(): Promise<void> {
    if (this.confirmed && this.listener) return;
    this.disconnect();

    const session = await this.deps.authSession.ensure();
    this.apiClient = session.apiClient;
    this.broadcasterUserId = session.broadcasterUserId;

    const listener = new EventSubWsListener({ apiClient: this.apiClient });
    this.listener = listener;

    listener.onUserSocketDisconnect((_userId, error) => {
      this.confirmed = false;
      console.warn(`[twitch/platform] socket disconnected${error ? `: ${error.message}` : ""}`);
    });
    listener.onRevoke((subscription, statusText) => {
      this.confirmed = false;
      console.error(
        `[twitch/platform] subscription ${subscription.id} revoked by Twitch (${statusText})`
      );
    });
    listener.onSubscriptionCreateFailure((subscription, error) => {
      this.confirmed = false;
      console.error(`[twitch/platform] subscription ${subscription.id} failed: ${error.message}`);
    });

    listener.start();

    this.subscribeAll(listener, session.broadcasterUserId);

    // Confirm one subscription so `connect()` resolving means "events will arrive", not "a
    // socket opened". Raid needs no scope, so it is the honest canary for the socket itself.
    try {
      await this.awaitFirstSubscription(listener);
      this.confirmed = true;
    } catch (error) {
      this.disconnect();
      throw error;
    }

    await this.pollViewers();
    this.pollTimer = setInterval(() => void this.pollViewers(), VIEWER_POLL_MS);
    this.pollTimer.unref?.();
  }

  disconnect(): void {
    this.confirmed = false;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.listener?.stop();
    this.listener = null;
    this.apiClient = null;
    this.broadcasterUserId = null;
  }

  /* --- internals --- */

  private subscribeAll(listener: EventSubWsListener, uid: string): void {
    listener.onStreamOnline(uid, () => {
      this.setStreamPhase("online");
      void this.pollViewers();
    });
    listener.onStreamOffline(uid, () => {
      this.setStreamPhase("offline");
      this.setViewers(null);
    });

    listener.onChannelRaidTo(uid, (event) => {
      this.emit({
        type: "raid",
        from: event.raidingBroadcasterName,
        fromDisplayName: event.raidingBroadcasterDisplayName,
        viewers: event.viewers,
      });
    });

    // Follow v2 needs a moderator id; the broadcaster is always a moderator of their own channel.
    listener.onChannelFollow(uid, uid, (event) => {
      this.emit({ type: "follow", user: event.userName, displayName: event.userDisplayName });
    });

    listener.onChannelSubscription(uid, (event) => {
      this.emit({
        type: "subscribe",
        user: event.userName,
        displayName: event.userDisplayName,
        tier: normalizeTier(event.tier),
        gifted: event.isGift,
      });
    });
    listener.onChannelSubscriptionGift(uid, (event) => {
      this.emit({
        type: "gift",
        gifter: event.gifterName,
        gifterDisplayName: event.gifterDisplayName,
        tier: normalizeTier(event.tier),
        total: event.amount,
        anonymous: event.isAnonymous,
      });
    });
    listener.onChannelSubscriptionMessage(uid, (event) => {
      this.emit({
        type: "resub",
        user: event.userName,
        displayName: event.userDisplayName,
        tier: normalizeTier(event.tier),
        cumulativeMonths: event.cumulativeMonths,
        ...(event.streakMonths == null ? {} : { streakMonths: event.streakMonths }),
        ...(event.messageText ? { message: event.messageText } : {}),
      });
    });

    listener.onChannelCheer(uid, (event) => {
      this.emit({
        type: "cheer",
        user: event.userName,
        displayName: event.userDisplayName,
        bits: event.bits,
        message: event.message,
        anonymous: event.isAnonymous,
      });
    });
  }

  private awaitFirstSubscription(listener: EventSubWsListener): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const success = listener.onSubscriptionCreateSuccess(() => {
        clearTimeout(timer);
        success.unbind();
        resolve();
      });
      const timer = setTimeout(() => {
        success.unbind();
        reject(
          new Error(
            `Twitch did not confirm any EventSub subscription within ` +
              `${SUBSCRIPTION_TIMEOUT_MS / 1000}s — treating stream events as unavailable`
          )
        );
      }, SUBSCRIPTION_TIMEOUT_MS);
      timer.unref?.();
    });
  }

  private async pollViewers(): Promise<void> {
    if (!this.apiClient || !this.broadcasterUserId) return;
    try {
      const stream = await this.apiClient.streams.getStreamByUserId(this.broadcasterUserId);
      this.setStreamPhase(stream ? "online" : "offline");
      this.setViewers(stream ? stream.viewers : null);
    } catch (error) {
      console.warn(
        `[twitch/platform] viewer poll failed: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  /** The first observation (previous === 'unknown') emits no event: a handler registered in start() is not owed one for pre-existing state. */
  private setStreamPhase(phase: StreamPhase): void {
    const previous = this.status;
    if (phase === previous) return;
    this.status = phase;
    if (previous === "unknown" || phase === "unknown") return;
    this.emit({ type: phase === "online" ? "stream.online" : "stream.offline" });
  }

  private setViewers(count: number | null): void {
    if (count === this.viewers) return;
    this.viewers = count;
    for (const handler of this.viewerHandlers) handler(count);
  }

  private emit(event: TwitchEvent): void {
    for (const handler of this.eventHandlers) handler(event);
  }
}

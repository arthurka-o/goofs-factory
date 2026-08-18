import { RefreshingAuthProvider } from "@twurple/auth";
import { ApiClient } from "@twurple/api";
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
 * Real Twitch chat via Twurple's EventSub WebSocket (Implementation Plan: "IRC/tmi.js is
 * being phased out in favor of EventSub"). Not exercised end-to-end without real Twitch app
 * credentials + a completed OAuth connect flow — see README's "Going live" section.
 */
export class TwitchChatSource implements ChatSource {
  private handlers = new Set<(msg: ChatMessage) => void>();
  private apiClient: ApiClient | null = null;
  private listener: EventSubWsListener | null = null;
  private broadcasterUserId: string | null = null;

  constructor(
    private db: Db,
    private streamerId: string
  ) {}

  async connect(): Promise<void> {
    const [row] = await this.db
      .select()
      .from(streamers)
      .where(eq(streamers.id, this.streamerId))
      .limit(1);

    if (!row?.twitchAccessTokenEnc || !row.twitchRefreshTokenEnc || !row.twitchUserId) {
      throw new Error(
        `Streamer ${this.streamerId} hasn't completed "Connect Twitch" yet — no stored tokens`
      );
    }

    const authProvider = new RefreshingAuthProvider({
      clientId: env.twitchClientId,
      clientSecret: env.twitchClientSecret,
    });

    authProvider.onRefresh(async (_userId, newTokenData) => {
      await this.db
        .update(streamers)
        .set({
          twitchAccessTokenEnc: encryptToken(newTokenData.accessToken),
          twitchRefreshTokenEnc: encryptToken(newTokenData.refreshToken ?? ""),
        })
        .where(eq(streamers.id, this.streamerId));
    });

    await authProvider.addUserForToken(
      {
        accessToken: decryptToken(row.twitchAccessTokenEnc),
        refreshToken: decryptToken(row.twitchRefreshTokenEnc),
        expiresIn: null,
        obtainmentTimestamp: 0,
      },
      ["chat"]
    );

    this.apiClient = new ApiClient({ authProvider });
    this.broadcasterUserId = row.twitchUserId;

    this.listener = new EventSubWsListener({ apiClient: this.apiClient });
    this.listener.start();

    this.listener.onChannelChatMessage(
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
  }

  onMessage(handler: (msg: ChatMessage) => void): Unsubscribe {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async sendMessage(text: string): Promise<void> {
    if (!this.apiClient || !this.broadcasterUserId) {
      throw new Error("TwitchChatSource not connected");
    }
    await this.apiClient.chat.sendChatMessage(this.broadcasterUserId, text);
  }

  disconnect(): void {
    this.listener?.stop();
  }
}

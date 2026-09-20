import type { Db } from "@goofs/db";
import type { ChatSource, TwitchSource } from "@goofs/goof-sdk";
import { TwitchAuthSession, TwitchPlatformSource } from "@goofs/twitch/real";
import { TwitchChatSource } from "../chatSource/twitch";

/**
 * Owns the **per-streamer** Twitch wiring the runtime used to keep one of, globally.
 *
 * Why this exists: {@link TwitchAuthSession} wraps a `RefreshingAuthProvider` whose refresh
 * hook persists whatever rotated token Twitch hands back — exactly so two consumers against
 * the same `streamers` row do not race each other clobbering what the other just wrote. One
 * `RefreshingAuthProvider` per streamer was the original invariant; the bug this fixes is that
 * "per streamer" silently collapsed to "per process, using `env.streamerId`'s row", which is
 * fine for the one-streamer dogfood world and broken the moment a second real streamer goes
 * live — their instance ends up reading chat through the env streamer's tokens, and Twitch
 * either rejects the subscription (token is not for this channel) or, worse, connects for the
 * wrong channel and no error surfaces.
 *
 * Both Twitch consumers — chat and platform — share one `TwitchAuthSession` per streamer for
 * the same race-prevention reason; each still opens its own EventSub WebSocket (well within
 * Twitch's per-user limit, and the two lifecycles are independent). The registry memoizes the
 * trio on first use, so two instances of one streamer share sockets and two streamers get two
 * sockets — no cross-talk, no surprises when `connectTwitch` is called for streamer B while
 * streamer A's instance is mid-stream.
 */
export interface TwitchSourcesDeps {
  db: Db;
  clientId: string;
  clientSecret: string;
  /**
   * Test seam: the chat source factory. Production builds the real EventSub-backed source;
   * the test harness plugs in a `SimulatedChatSource` so tests can drive `live`-routed
   * instances without credentials. Receives the auth session for parity with the default
   * factory, even though simulated sources ignore it.
   */
  createChat?: (auth: TwitchAuthSession) => ChatSource;
  /**
   * Test seam: the platform source factory. Same shape as `createChat`; the harness plugs
   * in a `SimulatedTwitchSource` for the same reason.
   */
  createPlatform?: (auth: TwitchAuthSession) => TwitchSource;
}

interface StreamerEntry {
  auth: TwitchAuthSession;
  chat: ChatSource;
  platform: TwitchSource;
}

export class TwitchSources {
  private readonly byStreamer = new Map<string, StreamerEntry>();
  private readonly createChat: (auth: TwitchAuthSession) => ChatSource;
  private readonly createPlatform: (auth: TwitchAuthSession) => TwitchSource;

  constructor(private readonly deps: TwitchSourcesDeps) {
    this.createChat =
      deps.createChat ?? ((auth: TwitchAuthSession) => new TwitchChatSource(auth));
    this.createPlatform =
      deps.createPlatform ??
      ((auth: TwitchAuthSession) => new TwitchPlatformSource({ authSession: auth }));
  }

  /** The chat source for `streamerId`. Constructed lazily on first use. */
  chatFor(streamerId: string): ChatSource {
    return this.ensure(streamerId).chat;
  }

  /** The platform source for `streamerId` (viewer count, raids/subs/etc.). Lazy. */
  platformFor(streamerId: string): TwitchSource {
    return this.ensure(streamerId).platform;
  }

  /** Connect the chat source for `streamerId`. Idempotent if already connected. */
  async connectChat(streamerId: string): Promise<void> {
    const chat = this.ensure(streamerId).chat as { connect?(): Promise<void> };
    if (typeof chat.connect === "function") await chat.connect();
  }

  /** Connect the platform source for `streamerId`. Idempotent if already connected. */
  async connectPlatform(streamerId: string): Promise<void> {
    const platform = this.ensure(streamerId).platform as { connect?(): Promise<void> };
    if (typeof platform.connect === "function") await platform.connect();
  }

  /**
   * Tear every socket down. Process-shutdown path; not used when an instance switches modes,
   * because the trio lives across instances of one streamer and across mode toggles.
   */
  disconnectAll(): void {
    for (const entry of this.byStreamer.values()) {
      const chat = entry.chat as { disconnect?(): void };
      const platform = entry.platform as { disconnect?(): void };
      chat.disconnect?.();
      platform.disconnect?.();
    }
  }

  private ensure(streamerId: string): StreamerEntry {
    const existing = this.byStreamer.get(streamerId);
    if (existing) return existing;

    const auth = new TwitchAuthSession({
      db: this.deps.db,
      streamerId,
      clientId: this.deps.clientId,
      clientSecret: this.deps.clientSecret,
    });
    const entry: StreamerEntry = {
      auth,
      chat: this.createChat(auth),
      platform: this.createPlatform(auth),
    };
    this.byStreamer.set(streamerId, entry);
    return entry;
  }
}

import type { Db } from "@goofs/db";
import type { ChatSource, TwitchSource } from "@goofs/goof-sdk";
import { TwitchAuthSession, TwitchPlatformSource } from "@goofs/twitch/real";
import { TwitchChatSource } from "../chat/twitch";

/** One `TwitchAuthSession` per streamer, shared by chat and platform: its refresh hook persists rotated tokens, so two sessions for one streamer race and clobber each other's writes. */
export interface TwitchSourcesDeps {
  db: Db;
  clientId: string;
  clientSecret: string;
  /** Test seam: the harness injects a simulated chat source so `live`-routed instances run without credentials; the auth argument exists for parity and is ignored. */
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

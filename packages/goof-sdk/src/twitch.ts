import type { Unsubscribe } from "./chat";
import type { ChatSourceIdentity } from "./chat";

export type PlatformId = "twitch";

export interface RaidEvent {
  /** The raiding broadcaster's login. */
  from: string;
  fromDisplayName: string;
  /** How many viewers the raid brought. Twitch's own number, not a headcount we take. */
  viewers: number;
}

/** Someone followed the channel. */
export interface FollowEvent {
  user: string;
  displayName: string;
}

/** `tier` is `1 | 2 | 3`; a Prime sub normalizes to `1`. A resub is a separate event ({@link ResubEvent}). */
export interface SubscribeEvent {
  user: string;
  displayName: string;
  tier: 1 | 2 | 3;
  /** True when this sub was gifted to them rather than bought by them. */
  gifted: boolean;
}

export interface ResubEvent {
  user: string;
  displayName: string;
  tier: 1 | 2 | 3;
  /** Total months subscribed, cumulative across any gaps. */
  cumulativeMonths: number;
  /** Current unbroken streak in months, when Twitch reports one. */
  streakMonths?: number;
  /** What they typed with the resub, if anything. */
  message?: string;
}

/**
 * A batch of gifted subs. One event per gift action, however many subs it covered.
 *
 * `gifter` is `null` for an anonymous gift — a goof thanking the gifter must handle that.
 */
export interface GiftEvent {
  gifter: string | null;
  gifterDisplayName: string | null;
  tier: 1 | 2 | 3;
  /** How many subs this gift covered. */
  total: number;
  anonymous: boolean;
}

/** `message` keeps Twitch's raw `cheerN` tokens, e.g. `"cheer100 nice run"`, not a cleaned string. */
export interface CheerEvent {
  user: string | null;
  displayName: string | null;
  bits: number;
  message: string;
  anonymous: boolean;
}

/** Whether the broadcast is live. `"unknown"` until the first Helix poll comes back. */
export type StreamPhase = "online" | "offline" | "unknown";

/* Twitch has no viewer-count-changed event: the count is polled every ~45s, so it lags real time and is `null` before the first poll and while offline. */
export interface TwitchViewers {
  /** The most recent polled count, or `null` before the first poll / while offline. */
  current(): number | null;
  /** The count is raw, not smoothed, so `count >= threshold` can flip every poll; debounce inside the handler if that flicker matters. */
  onChange(handler: (count: number) => void): Unsubscribe;
}

/** Stream lifecycle. `status()` is also readable synchronously for a view that renders it. */
export interface TwitchStream {
  status(): StreamPhase;
  onOnline(handler: () => void): Unsubscribe;
  onOffline(handler: () => void): Unsubscribe;
}

/** Nothing is buffered: a handler registered after an event has already happened does not receive it. */
export interface TwitchEvents {
  onRaid(handler: (event: RaidEvent) => void): Unsubscribe;
  onFollow(handler: (event: FollowEvent) => void): Unsubscribe;
  onSubscribe(handler: (event: SubscribeEvent) => void): Unsubscribe;
  onResub(handler: (event: ResubEvent) => void): Unsubscribe;
  onGift(handler: (event: GiftEvent) => void): Unsubscribe;
  onCheer(handler: (event: CheerEvent) => void): Unsubscribe;
}

/** Before Twitch is connected, every method is a no-op that logs once to the panel: `viewers.current()` is `null`, `stream.status()` is `"unknown"`, no handler fires. */
export interface TwitchContext {
  viewers: TwitchViewers;
  stream: TwitchStream;
  events: TwitchEvents;
}

/* These steps are mixed into `GoofTest` only when `TPlatform` includes `"twitch"`; each is async and settles before it resolves. */
export interface TwitchTestSteps {
  /** The count moves the instant you set it, rather than on the ~45s poll; pass `null` to model the stream going offline. */
  setViewers(count: number | null): Promise<void>;

  /** Someone raids the channel — `goof.twitch.events.onRaid`. */
  raid(opts: { from?: string; viewers: number }): Promise<void>;

  /** Someone follows — `goof.twitch.events.onFollow`. */
  follow(from?: string): Promise<void>;

  /** A new subscription — `goof.twitch.events.onSubscribe`. */
  sub(opts?: { from?: string; tier?: 1 | 2 | 3; gifted?: boolean }): Promise<void>;

  /** A resub with a message — `goof.twitch.events.onResub`. */
  resub(opts?: {
    from?: string;
    tier?: 1 | 2 | 3;
    cumulativeMonths?: number;
    message?: string;
  }): Promise<void>;

  /** Gifted subs — `goof.twitch.events.onGift`. `gifter: null` models an anonymous gift. */
  gift(opts?: { gifter?: string | null; tier?: 1 | 2 | 3; total?: number }): Promise<void>;

  /** Bits cheered — `goof.twitch.events.onCheer`. `user: null` models an anonymous cheer. */
  cheer(opts: { user?: string | null; bits: number; message?: string }): Promise<void>;

  /** The broadcast goes live — `goof.twitch.stream.onOnline`. */
  streamOnline(): Promise<void>;

  /** The broadcast ends — `goof.twitch.stream.onOffline`. */
  streamOffline(): Promise<void>;
}

export type TwitchTestStepsFor<TPlatform extends PlatformId> = "twitch" extends TPlatform
  ? TwitchTestSteps
  : unknown;

export type TwitchEvent =
  | ({ type: "raid" } & RaidEvent)
  | ({ type: "follow" } & FollowEvent)
  | ({ type: "subscribe" } & SubscribeEvent)
  | ({ type: "resub" } & ResubEvent)
  | ({ type: "gift" } & GiftEvent)
  | ({ type: "cheer" } & CheerEvent)
  | { type: "stream.online" }
  | { type: "stream.offline" };

export interface TwitchSource {
  /** The latest polled count, or `null` before the first poll / while offline. */
  viewerCount(): number | null;
  onViewerCount(handler: (count: number | null) => void): Unsubscribe;
  streamStatus(): StreamPhase;
  onEvent(handler: (event: TwitchEvent) => void): Unsubscribe;
  /** Who this source is standing in for — so a rehearsal cannot be detected by identity. */
  identity(): ChatSourceIdentity;
}

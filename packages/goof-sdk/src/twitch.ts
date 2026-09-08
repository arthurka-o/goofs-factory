import type { Unsubscribe } from "./chat";
import type { ChatSourceIdentity } from "./chat";

/**
 * Platform-specific reach lives under a namespace named for the platform it belongs to, not
 * behind a platform-neutral abstraction. See `docs/Platforms.md` for why: channel points,
 * predictions, raids, bits, hype trains are Twitch products with no YouTube or Kick equivalent,
 * so a neutral `PlatformEvents` interface would either shrink to the intersection (losing every
 * interesting mechanic) or fill up with `// null on YouTube` landmines — and an interface whose
 * only implementation is Twitch for a year is `selectedViewer` again, one size larger.
 *
 * The "no vendor vocabulary" rule is really two rules. The **TTS/LLM vendor-name ban stays**:
 * those are swappable backends and a goof coupled to one breaks the day the streamer switches.
 * The **platform-name ban is lifted**: Twitch/YouTube/Kick are product choices a streamer makes,
 * everyone knows the names, non-parity is permanent, and the streamer picks the target platform
 * before describing the goof. So this file names Twitch freely, the same way `@goofs/tts` names
 * its vendors — except `@goofs/tts` is where vendor names are *contained*, and this is contract.
 */

/** The platforms a goof can target. One per goof — a port to another platform is a regeneration. */
export type PlatformId = "twitch";

/* --------------------------------------------------------------------------------------- */
/* Normalized event payloads                                                                 */
/*                                                                                          */
/* Twitch payloads, stripped of everything platform-shaped: no raw EventSub envelope, no    */
/* `_id` fields, no badge blobs. What a goof gets is the handful of fields the mechanic      */
/* actually turns on.                                                                        */
/* --------------------------------------------------------------------------------------- */

/** Someone raided the channel, bringing their viewers with them. */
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

/**
 * A new subscription — someone who was not subscribed now is.
 *
 * `tier` is `1 | 2 | 3`; a Prime sub normalizes to `1`, because "which paid tier" is the only
 * distinction a goof has ever wanted and Prime is tier 1's price to the viewer. A *resub* is a
 * separate event ({@link ResubEvent}); this one fires once, when the sub first starts.
 */
export interface SubscribeEvent {
  user: string;
  displayName: string;
  tier: 1 | 2 | 3;
  /** True when this sub was gifted to them rather than bought by them. */
  gifted: boolean;
}

/**
 * A resubscription the viewer chose to announce — Twitch's `channel.subscription.message`.
 *
 * Distinct from {@link SubscribeEvent} because the interesting fields are different: a resub
 * carries how long they have been subscribed and an optional message, and that is what a
 * "shout out my loyal subs" mechanic reads.
 */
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

/**
 * Bits cheered in chat. `user` is `null` for an anonymous cheer.
 *
 * The `message` still contains the raw `cheerN` tokens Twitch leaves in it — a goof rendering
 * it should expect `"cheer100 nice run"`, not a cleaned string.
 */
export interface CheerEvent {
  user: string | null;
  displayName: string | null;
  bits: number;
  message: string;
  anonymous: boolean;
}

/** Whether the broadcast is live. `"unknown"` until the first Helix poll comes back. */
export type StreamPhase = "online" | "offline" | "unknown";

/* --------------------------------------------------------------------------------------- */
/* What a goof sees: goof.twitch                                                             */
/* --------------------------------------------------------------------------------------- */

/**
 * The polled viewer count. A live number and nothing else — what a goof does with it (compare
 * it to a threshold, invert on a direction control, debounce, drive an animation) is the goof's
 * own logic, not a platform helper.
 *
 * Twitch has no "viewer count changed" event — the number comes from polling Helix `GET
 * /streams` every ~45s — so the value here lags real time by up to that, and is `null` before
 * the first poll (and whenever the stream is offline). It is **not** smoothed: what a poll
 * returns is what you get, deduplicated only against an unchanged value.
 */
export interface TwitchViewers {
  /** The most recent polled count, or `null` before the first poll / while offline. */
  current(): number | null;
  /**
   * Fires on each ~45s poll whose count differs from the last — an unchanged count is not
   * re-emitted, but the value is otherwise raw, not debounced or averaged.
   *
   * The rawness matters if you compare the count to a threshold: a stream sitting right on the
   * line will read a few viewers either side of it poll to poll, so a plain `count >= threshold`
   * flips state every poll. If that flicker matters for your goof, debounce inside the handler
   * (e.g. require the same side twice, or hold a short timer); a stream nowhere near the
   * threshold never notices either way.
   */
  onChange(handler: (count: number) => void): Unsubscribe;
}

/** Stream lifecycle. `status()` is also readable synchronously for a view that renders it. */
export interface TwitchStream {
  status(): StreamPhase;
  onOnline(handler: () => void): Unsubscribe;
  onOffline(handler: () => void): Unsubscribe;
}

/**
 * Channel events. Each handler fires once per event with the normalized payload above; a goof
 * that only cares about tier-3 subs filters inside its own handler.
 *
 * Nothing here is buffered — a handler registered after an event has already happened does not
 * receive it. Register in `start()`, like every other subscription.
 */
export interface TwitchEvents {
  onRaid(handler: (event: RaidEvent) => void): Unsubscribe;
  onFollow(handler: (event: FollowEvent) => void): Unsubscribe;
  onSubscribe(handler: (event: SubscribeEvent) => void): Unsubscribe;
  onResub(handler: (event: ResubEvent) => void): Unsubscribe;
  onGift(handler: (event: GiftEvent) => void): Unsubscribe;
  onCheer(handler: (event: CheerEvent) => void): Unsubscribe;
}

/**
 * `goof.twitch` — present on the context only for a goof that picked Twitch as its platform.
 *
 * **Before the streamer has finished connecting Twitch, every method here is a no-op that logs
 * once to the panel** — the same shape as `goof.audio.play` on a control with no clip assigned.
 * `viewers.current()` returns `null`, `stream.status()` returns `"unknown"`, and no event
 * handler ever fires. A goof does not need to guard for this; it degrades to doing nothing
 * visible, which the streamer sees explained in the panel log rather than as a crash.
 */
export interface TwitchContext {
  viewers: TwitchViewers;
  stream: TwitchStream;
  events: TwitchEvents;
}

/* --------------------------------------------------------------------------------------- */
/* What a Twitch test drives: the extra steps on `GoofTest` for a Twitch goof                */
/* --------------------------------------------------------------------------------------- */

/**
 * The steps a `logic.test.ts` case gets *in addition to* the neutral `GoofTest` handle, for a
 * goof that picked Twitch. They drive the simulated Twitch source the same way `say()` drives
 * simulated chat: each is async and settles before it resolves, and each is a no-op mismatch
 * for a goof that did not pick Twitch — which is why they live here rather than on `GoofTest`
 * itself, so a non-Twitch goof's prompt surface never mentions them.
 *
 * Mixed into `GoofTest` by {@link TwitchTestStepsFor} only when `TPlatform` includes `"twitch"`.
 */
export interface TwitchTestSteps {
  /**
   * Sets the viewer count the goof reads through `goof.twitch.viewers`, and settles.
   *
   * The count is normally polled every ~45s; here it moves the instant you set it, so a
   * case can drive it across a threshold deterministically. Pass a number to set it, or `null`
   * to model the stream going offline / the count being unavailable.
   */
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

/**
 * `TwitchTestSteps` for a goof that picked Twitch, `unknown` (i.e. nothing added) otherwise.
 * `T & unknown` is `T`, so intersecting this onto the neutral handle is a no-op for a
 * non-Twitch goof.
 */
export type TwitchTestStepsFor<TPlatform extends PlatformId> = "twitch" extends TPlatform
  ? TwitchTestSteps
  : unknown;

/* --------------------------------------------------------------------------------------- */
/* The runtime seam: TwitchSource                                                            */
/* --------------------------------------------------------------------------------------- */

/**
 * One normalized event off the platform source. The union the {@link TwitchSource} emits;
 * `TwitchContext` fans it out into the per-type handler lists a goof registers.
 */
export type TwitchEvent =
  | ({ type: "raid" } & RaidEvent)
  | ({ type: "follow" } & FollowEvent)
  | ({ type: "subscribe" } & SubscribeEvent)
  | ({ type: "resub" } & ResubEvent)
  | ({ type: "gift" } & GiftEvent)
  | ({ type: "cheer" } & CheerEvent)
  | { type: "stream.online" }
  | { type: "stream.offline" };

/**
 * The platform-side data source behind `goof.twitch`. Implemented by the real Twitch
 * EventSub + Helix source, the simulated source a rehearsal drives, and the router that swaps
 * between them per instance. Goofs never see this — they only ever get `TwitchContext`.
 *
 * Parallel to `ChatSource`, and swapped on the same `test`/`live` axis: a rehearsed instance
 * reads a `SimulatedTwitchSource`, a live one reads the channel, and a goof cannot tell which.
 */
export interface TwitchSource {
  /** The latest polled count, or `null` before the first poll / while offline. */
  viewerCount(): number | null;
  onViewerCount(handler: (count: number | null) => void): Unsubscribe;
  streamStatus(): StreamPhase;
  onEvent(handler: (event: TwitchEvent) => void): Unsubscribe;
  /** Who this source is standing in for — so a rehearsal cannot be detected by identity. */
  identity(): ChatSourceIdentity;
}

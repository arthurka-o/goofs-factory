import type {
  CheerEvent,
  FollowEvent,
  GiftEvent,
  RaidEvent,
  ResubEvent,
  StreamPhase,
  SubscribeEvent,
  TwitchContext,
  TwitchSource,
  Unsubscribe,
} from "@goofs/goof-sdk";
import type {
  DeclaredPaths,
  DriverHooks,
  DriverInfo,
  TwitchDriver,
} from "@goofs/goof-sdk/driver";

export const TWITCH_DRIVER_INFO: DriverInfo<DeclaredPaths<TwitchContext>> = {
  id: "twitch",
  label: "Twitch",
  summary:
    "Twitch-specific reach (viewer count, stream lifecycle, raids, follows, subs, cheers) is " +
    "available; anything specific to another platform is not.",
  declarations: ["twitch.d.ts"],
  publicActing: [],
};

export interface TwitchDriverDeps extends DriverHooks {
  /** Absent means the streamer has not finished connecting Twitch. */
  source?: TwitchSource;
}

/**
 * No `source` means Twitch is not connected: every function is a no-op that logs once.
 * `viewers.current` answers `null`, `stream.status` answers `"unknown"`, no handler fires.
 */
const NO_SOURCE_MESSAGE =
  "goof.twitch was used before Twitch is connected — finish connecting Twitch and this will " +
  "start working. Until then it does nothing.";

export function createTwitchDriver(deps: TwitchDriverDeps): TwitchDriver {
  const subscriptions: Unsubscribe[] = [];
  let warnedNoSource = false;

  const warnNoSource = (): void => {
    if (warnedNoSource) return;
    warnedNoSource = true;
    deps.onLog("warn", NO_SOURCE_MESSAGE);
  };

  const raids = new Set<(event: RaidEvent) => void>();
  const follows = new Set<(event: FollowEvent) => void>();
  const subscribes = new Set<(event: SubscribeEvent) => void>();
  const resubscribes = new Set<(event: ResubEvent) => void>();
  const gifts = new Set<(event: GiftEvent) => void>();
  const cheers = new Set<(event: CheerEvent) => void>();
  const onlines = new Set<() => void>();
  const offlines = new Set<() => void>();

  const each = <TArgs extends unknown[]>(
    set: Set<(...args: TArgs) => void>,
    ...args: TArgs
  ): void => {
    for (const handler of set) handler(...args);
  };

  /** Registers a handler on one event-backed set; the platform calls it through the guard. */
  const subscribe = <TArgs extends unknown[]>(
    set: Set<(...args: TArgs) => void>,
    what: string,
    handler: (...args: TArgs) => void
  ): Unsubscribe => {
    if (!deps.source) {
      warnNoSource();
      return () => {};
    }
    const guarded = deps.guard(what, handler);
    set.add(guarded);
    const unsubscribe = (): void => {
      set.delete(guarded);
    };
    subscriptions.push(unsubscribe);
    return unsubscribe;
  };

  if (deps.source) {
    subscriptions.push(
      deps.source.onEvent((event) => {
        switch (event.type) {
          case "raid":
            return each(raids, event);
          case "follow":
            return each(follows, event);
          case "subscribe":
            return each(subscribes, event);
          case "resub":
            return each(resubscribes, event);
          case "gift":
            return each(gifts, event);
          case "cheer":
            return each(cheers, event);
          case "stream.online":
            return each(onlines);
          case "stream.offline":
            return each(offlines);
          default: {
            const unreachable: never = event;
            return unreachable;
          }
        }
      })
    );
  }

  const context: TwitchContext = {
    viewers: {
      current: (): number | null => {
        if (!deps.source) {
          warnNoSource();
          return null;
        }
        return deps.source.viewerCount();
      },
      onChange: (handler: (count: number) => void): Unsubscribe => {
        if (!deps.source) {
          warnNoSource();
          return () => {};
        }
        const guarded = deps.guard("The handler for twitch.viewers.onChange", handler);
        const unsubscribe = deps.source.onViewerCount((count) => {
          if (count !== null) guarded(count);
        });
        subscriptions.push(unsubscribe);
        return unsubscribe;
      },
    },
    stream: {
      status: (): StreamPhase => {
        if (!deps.source) {
          warnNoSource();
          return "unknown";
        }
        return deps.source.streamStatus();
      },
      onOnline: (handler: () => void): Unsubscribe =>
        subscribe(onlines, "The handler for twitch.stream.onOnline", handler),
      onOffline: (handler: () => void): Unsubscribe =>
        subscribe(offlines, "The handler for twitch.stream.offline", handler),
    },
    events: {
      onRaid: (handler: (event: RaidEvent) => void): Unsubscribe =>
        subscribe(raids, "The handler for twitch.events.onRaid", handler),
      onFollow: (handler: (event: FollowEvent) => void): Unsubscribe =>
        subscribe(follows, "The handler for twitch.events.onFollow", handler),
      onSubscribe: (handler: (event: SubscribeEvent) => void): Unsubscribe =>
        subscribe(subscribes, "The handler for twitch.events.onSubscribe", handler),
      onResub: (handler: (event: ResubEvent) => void): Unsubscribe =>
        subscribe(resubscribes, "The handler for twitch.events.onResub", handler),
      onGift: (handler: (event: GiftEvent) => void): Unsubscribe =>
        subscribe(gifts, "The handler for twitch.events.onGift", handler),
      onCheer: (handler: (event: CheerEvent) => void): Unsubscribe =>
        subscribe(cheers, "The handler for twitch.events.onCheer", handler),
    },
  };

  let disposed = false;

  return {
    context,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const unsubscribe of subscriptions) unsubscribe();
      subscriptions.length = 0;
    },
  };
}

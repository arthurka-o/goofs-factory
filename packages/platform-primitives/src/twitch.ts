import type {
  GoofCapability,
  LogLevel,
  TwitchContext,
  TwitchEvent,
  TwitchSource,
  Unsubscribe,
} from "@goofs/goof-sdk";

/**
 * Builds the `goof.twitch` object from an injected {@link TwitchSource}. Pure fan-out: the
 * viewer count and the event streams, normalized, with nothing decided on the goof's behalf.
 *
 * **No source injected → every method is a logged no-op.** That is the "before the streamer
 * finished connecting Twitch" case (`docs/Platforms.md` open question 2): consistent with
 * `goof.audio.play` on an unassigned control, the goof degrades to doing nothing visible and
 * the streamer sees why in the panel log, once, rather than a crash. The warning is deduped
 * the same way `useCapability` and `warnOnceAboutClip` are.
 */
export interface TwitchDirectorDeps {
  source?: TwitchSource;
  useCapability: (name: GoofCapability) => void;
  onLog: (level: LogLevel, message: string) => void;
}

export interface TwitchDirectorHandle {
  context: TwitchContext;
  dispose(): void;
}

const NO_SOURCE_MESSAGE =
  "goof.twitch was used before Twitch is connected — finish connecting Twitch and this will " +
  "start working. Until then it does nothing.";

export function createTwitchDirector(deps: TwitchDirectorDeps): TwitchDirectorHandle {
  const subscriptions: Unsubscribe[] = [];
  let warnedNoSource = false;

  const warnNoSource = (): void => {
    if (warnedNoSource) return;
    warnedNoSource = true;
    deps.onLog("warn", NO_SOURCE_MESSAGE);
  };

  /** Fan-out sets, one per event kind. The single `source.onEvent` subscription feeds them. */
  const eventHandlers: { [K in TwitchEvent["type"]]: Set<(event: never) => void> } = {
    raid: new Set(),
    follow: new Set(),
    subscribe: new Set(),
    resub: new Set(),
    gift: new Set(),
    cheer: new Set(),
    "stream.online": new Set(),
    "stream.offline": new Set(),
  };

  if (deps.source) {
    subscriptions.push(
      deps.source.onEvent((event) => {
        for (const handler of eventHandlers[event.type]) {
          (handler as (e: TwitchEvent) => void)(event);
        }
      })
    );
  }

  /** Registers a handler for one event kind, warning once if there is no source behind it. */
  function subscribeEvent<E extends TwitchEvent["type"]>(
    kind: E,
    handler: (event: Extract<TwitchEvent, { type: E }>) => void,
    capability: GoofCapability
  ): Unsubscribe {
    deps.useCapability(capability);
    if (!deps.source) {
      warnNoSource();
      return () => {};
    }
    const set = eventHandlers[kind] as Set<(event: unknown) => void>;
    set.add(handler as (event: unknown) => void);
    const unsubscribe = () => set.delete(handler as (event: unknown) => void);
    subscriptions.push(unsubscribe);
    return unsubscribe;
  }

  const context: TwitchContext = {
    viewers: {
      current() {
        deps.useCapability("twitch:viewers");
        if (!deps.source) {
          warnNoSource();
          return null;
        }
        return deps.source.viewerCount();
      },

      onChange(handler) {
        deps.useCapability("twitch:viewers");
        if (!deps.source) {
          warnNoSource();
          return () => {};
        }
        const unsubscribe = deps.source.onViewerCount((count) => {
          if (count !== null) handler(count);
        });
        subscriptions.push(unsubscribe);
        return unsubscribe;
      },
    },

    stream: {
      status() {
        deps.useCapability("twitch:events");
        if (!deps.source) {
          warnNoSource();
          return "unknown";
        }
        return deps.source.streamStatus();
      },
      onOnline(handler) {
        return subscribeEvent("stream.online", () => handler(), "twitch:events");
      },
      onOffline(handler) {
        return subscribeEvent("stream.offline", () => handler(), "twitch:events");
      },
    },

    events: {
      onRaid: (handler) => subscribeEvent("raid", (e) => handler(e), "twitch:events"),
      onFollow: (handler) => subscribeEvent("follow", (e) => handler(e), "twitch:events"),
      onSubscribe: (handler) => subscribeEvent("subscribe", (e) => handler(e), "twitch:events"),
      onResub: (handler) => subscribeEvent("resub", (e) => handler(e), "twitch:events"),
      onGift: (handler) => subscribeEvent("gift", (e) => handler(e), "twitch:events"),
      onCheer: (handler) => subscribeEvent("cheer", (e) => handler(e), "twitch:events"),
    },
  };

  return {
    context,
    dispose() {
      for (const unsubscribe of subscriptions) unsubscribe();
      subscriptions.length = 0;
      for (const set of Object.values(eventHandlers)) set.clear();
    },
  };
}

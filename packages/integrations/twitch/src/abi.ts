import type { LogLevel, TwitchContext, TwitchEvent, TwitchSource, Unsubscribe } from "@goofs/goof-sdk";
import type { AbiFunction, Integration, IntegrationAbi } from "@goofs/goof-sdk/abi";

/**
 * The dotted path of every function a namespace declares: a member that is itself callable is a
 * leaf, anything else is a namespace to walk into.
 */
type DeclaredPaths<T> = {
  [K in keyof T & string]: T[K] extends (...args: never[]) => unknown
    ? K
    : T[K] extends object
      ? `${K}.${DeclaredPaths<T[K]>}`
      : never;
}[keyof T & string];

/** FUNCTIONS must list exactly the names in TwitchContext: a missing name is a method bundles can call but the runtime will not have. */
type TwitchFunctionName = DeclaredPaths<TwitchContext>;

/**
 * The functions `goof.twitch` exposes, checked against {@link TwitchFunctionName}: a declared
 * name with no entry here, or an entry no declaration names, does not compile.
 */
const FUNCTIONS = {
  "viewers.current": { kind: "get" },
  "viewers.onChange": { kind: "subscribe" },
  "stream.status": { kind: "get", capability: "twitch:events" },
  "stream.onOnline": { kind: "subscribe", capability: "twitch:events" },
  "stream.onOffline": { kind: "subscribe", capability: "twitch:events" },
  "events.onRaid": { kind: "subscribe", capability: "twitch:events" },
  "events.onFollow": { kind: "subscribe", capability: "twitch:events" },
  "events.onSubscribe": { kind: "subscribe", capability: "twitch:events" },
  "events.onResub": { kind: "subscribe", capability: "twitch:events" },
  "events.onGift": { kind: "subscribe", capability: "twitch:events" },
  "events.onCheer": { kind: "subscribe", capability: "twitch:events" },
} satisfies Record<TwitchFunctionName, AbiFunction>;

/** Capability defaults to the namespace segment (`viewers.*` → `twitch:viewers`); `stream.*` and `events.*` are one reach, charged to `twitch:events`. */
export const TWITCH_ABI: IntegrationAbi = {
  id: "twitch",
  label: "Twitch",
  summary:
    "Twitch-specific reach (viewer count, stream lifecycle, raids, follows, subs, cheers) is " +
    "available; anything specific to another platform is not.",
  declarations: ["twitch.d.ts"],
  functions: FUNCTIONS,
};

/**
 * No `source` means Twitch is not connected: every function is a no-op that logs once.
 * `viewers.current` answers `null`, `stream.status` answers `"unknown"`, no handler fires.
 */
export interface TwitchIntegrationDeps {
  /** Absent means the streamer has not finished connecting Twitch. */
  source?: TwitchSource;
  onLog: (level: LogLevel, message: string) => void;
}

const NO_SOURCE_MESSAGE =
  "goof.twitch was used before Twitch is connected — finish connecting Twitch and this will " +
  "start working. Until then it does nothing.";

/** The names in the table a handler can be registered on — the only names an event may feed. */
type EventSubscriptionName = {
  [K in keyof typeof FUNCTIONS]: (typeof FUNCTIONS)[K] extends { kind: "subscribe" } ? K : never;
}[keyof typeof FUNCTIONS];

/** The subscription each event type feeds. */
const EVENT_BY_TYPE: Record<TwitchEvent["type"], EventSubscriptionName> = {
  raid: "events.onRaid",
  follow: "events.onFollow",
  subscribe: "events.onSubscribe",
  resub: "events.onResub",
  gift: "events.onGift",
  cheer: "events.onCheer",
  "stream.online": "stream.onOnline",
  "stream.offline": "stream.onOffline",
};

/** The subscriptions the event feed fills, by name. */
const EVENT_SUBSCRIPTIONS: ReadonlySet<string> = new Set(Object.values(EVENT_BY_TYPE));

export function createTwitchIntegration(deps: TwitchIntegrationDeps): Integration {
  const subscriptions: Unsubscribe[] = [];
  let warnedNoSource = false;

  const warnNoSource = (): void => {
    if (warnedNoSource) return;
    warnedNoSource = true;
    deps.onLog("warn", NO_SOURCE_MESSAGE);
  };

  /** Handlers per subscription name. The single event feed fills them. */
  const handlers = new Map<string, Set<(payload: unknown) => void>>();

  const handlersFor = (name: string): Set<(payload: unknown) => void> => {
    const existing = handlers.get(name);
    if (existing) return existing;
    const set = new Set<(payload: unknown) => void>();
    handlers.set(name, set);
    return set;
  };

  if (deps.source) {
    subscriptions.push(
      deps.source.onEvent((event) => {
        const set = handlers.get(EVENT_BY_TYPE[event.type]);
        if (!set) return;
        // The stream lifecycle handlers take no argument; the channel events get the payload.
        if (event.type === "stream.online" || event.type === "stream.offline") {
          for (const handler of set) (handler as () => void)();
          return;
        }
        for (const handler of set) handler(event);
      })
    );
  }

  /** Registers a handler for one event-backed subscription. */
  const subscribeEvent = (name: string, handler: (payload: unknown) => void): Unsubscribe => {
    if (!deps.source) {
      warnNoSource();
      return () => {};
    }
    const set = handlersFor(name);
    set.add(handler);
    const unsubscribe = () => {
      set.delete(handler);
    };
    subscriptions.push(unsubscribe);
    return unsubscribe;
  };

  /** Registers a handler for the polled viewer count. A count of `null` is not a change. */
  const subscribeViewerCount = (handler: (payload: unknown) => void): Unsubscribe => {
    if (!deps.source) {
      warnNoSource();
      return () => {};
    }
    const unsubscribe = deps.source.onViewerCount((count) => {
      if (count !== null) handler(count);
    });
    subscriptions.push(unsubscribe);
    return unsubscribe;
  };

  return {
    abi: TWITCH_ABI,

    get(name) {
      if (name === "viewers.current") {
        if (!deps.source) {
          warnNoSource();
          return null;
        }
        return deps.source.viewerCount();
      }
      if (name === "stream.status") {
        if (!deps.source) {
          warnNoSource();
          return "unknown";
        }
        return deps.source.streamStatus();
      }
      throw new Error(`twitch exposes no get "${name}"`);
    },

    subscribe(name, handler) {
      if (name === "viewers.onChange") return subscribeViewerCount(handler);
      if (EVENT_SUBSCRIPTIONS.has(name)) return subscribeEvent(name, handler);
      throw new Error(`twitch exposes no subscription "${name}"`);
    },

    call(name) {
      throw new Error(`twitch exposes no call "${name}"`);
    },

    dispose() {
      for (const unsubscribe of subscriptions) unsubscribe();
      subscriptions.length = 0;
      for (const set of handlers.values()) set.clear();
    },
  };
}

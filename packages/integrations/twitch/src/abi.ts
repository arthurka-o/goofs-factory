/**
 * Twitch's ABI, and the integration that answers it.
 *
 * The ABI is the table of functions `goof.twitch` exposes — which ones exist, how each is
 * reached, and which capability each is charged to. It is what the platform dispatches on, so
 * the platform never branches on the word "twitch". The implementation below is the other half:
 * it answers that table by name, reading the source.
 *
 * **The declarations are not part of the ABI.** `declarations` names the files that describe
 * this namespace to a model — `twitch.ts` and the `twitch.d.ts` the compiler emits from it —
 * and those live in `@goofs/goof-sdk`, because a bundle typechecks against them and the
 * generation prompt shows them verbatim. A declaration is TypeScript with its doc comments;
 * this table is the machine-readable half. Keeping them apart means neither has to be parsed
 * out of the other.
 *
 * What they do share is the list of function names, and that list is derived from
 * `TwitchContext` below rather than written twice, so the two halves cannot disagree about
 * which functions exist.
 */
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

/**
 * Every function name `TwitchContext` promises, as the dotted path it has inside `goof.twitch`.
 *
 * The declarations are what a bundle typechecks against and what the generation prompt shows
 * verbatim, so this is the list the table has to answer exactly: a name the table drops is a
 * method a bundle can call and the runtime will not have, and a name the table adds is a method
 * the runtime offers that no prompt described. Derived here rather than written twice, so the
 * two halves cannot disagree about which functions exist.
 */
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

/**
 * What `goof.twitch` offers, as data.
 *
 * The two `viewers.*` functions are charged to `twitch:viewers` by the default rule — the
 * namespace segment is the token — and everything else to `twitch:events`, because the stream
 * lifecycle and the channel events are one reach even though they are three namespaces.
 */
export const TWITCH_ABI: IntegrationAbi = {
  id: "twitch",
  version: 1,
  label: "Twitch",
  summary:
    "Twitch-specific reach (viewer count, stream lifecycle, raids, follows, subs, cheers) is " +
    "available; anything specific to another platform is not.",
  declarations: ["twitch.ts", "twitch.d.ts"],
  functions: FUNCTIONS,
};

/**
 * What the Twitch integration needs to answer: the source to read, and where a log line goes.
 *
 * **No source means the streamer has not finished connecting Twitch**, and every function is
 * then a no-op that logs once per integration — `viewers.current` answers `null`, `stream.status`
 * answers `"unknown"`, and no handler ever fires. A goof does not have to guard for this: it
 * degrades to doing nothing visible, and the streamer sees why in the panel log.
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

/**
 * Builds the Twitch integration: the ABI, and an implementation that answers its function names.
 *
 * One `source.onEvent` subscription feeds every event-backed handler, and the viewer count has
 * its own subscription to the source's polled count. Nothing here decides what a goof does with
 * what it receives — the payloads are the normalized events themselves.
 */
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

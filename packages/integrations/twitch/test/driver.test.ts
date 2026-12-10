import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ChatSourceIdentity,
  LogLevel,
  StreamPhase,
  TwitchEvent,
  TwitchSource,
  Unsubscribe,
} from "@goofs/goof-sdk";
import { createTwitchDriver, TWITCH_DRIVER_INFO } from "../src/driver";

const NO_SOURCE_MESSAGE =
  "goof.twitch was used before Twitch is connected — finish connecting Twitch and this will " +
  "start working. Until then it does nothing.";

interface Hooks {
  logs: { level: LogLevel; message: string }[];
  guarded: string[];
  onLog: (level: LogLevel, message: string) => void;
  guard: <TArgs extends unknown[]>(
    what: string,
    handler: (...args: TArgs) => unknown
  ) => (...args: TArgs) => void;
}

function makeHooks(): Hooks {
  const logs: { level: LogLevel; message: string }[] = [];
  const guarded: string[] = [];
  return {
    logs,
    guarded,
    onLog: (level, message) => {
      logs.push({ level, message });
    },
    guard: (what, handler) => {
      guarded.push(what);
      return (...args) => {
        handler(...args);
      };
    },
  };
}

/** A source that counts what the driver subscribes to, so the feed can be counted. */
class CountingSource implements TwitchSource {
  viewers: number | null = 7;
  viewerHandlers = new Set<(count: number | null) => void>();
  eventHandlers = new Set<(event: TwitchEvent) => void>();
  eventSubscriptions = 0;
  unsubscribed = 0;

  viewerCount(): number | null {
    return this.viewers;
  }

  onViewerCount(handler: (count: number | null) => void): Unsubscribe {
    this.viewerHandlers.add(handler);
    return () => {
      this.viewerHandlers.delete(handler);
      this.unsubscribed += 1;
    };
  }

  streamStatus(): StreamPhase {
    return "online";
  }

  onEvent(handler: (event: TwitchEvent) => void): Unsubscribe {
    this.eventHandlers.add(handler);
    this.eventSubscriptions += 1;
    return () => {
      this.eventHandlers.delete(handler);
      this.unsubscribed += 1;
    };
  }

  identity(): ChatSourceIdentity {
    return { id: "twitch", label: "Twitch" };
  }

  emit(event: TwitchEvent): void {
    for (const handler of this.eventHandlers) handler(event);
  }

  poll(count: number | null): void {
    this.viewers = count;
    for (const handler of this.viewerHandlers) handler(count);
  }
}

function makeDriver(source?: CountingSource) {
  const hooks = makeHooks();
  const deps = source
    ? { onLog: hooks.onLog, guard: hooks.guard, source }
    : { onLog: hooks.onLog, guard: hooks.guard };
  return { driver: createTwitchDriver(deps), hooks };
}

test("the driver info names the twitch namespace and claims no public reach", () => {
  assert.equal(TWITCH_DRIVER_INFO.id, "twitch");
  assert.equal(TWITCH_DRIVER_INFO.label, "Twitch");
  assert.deepEqual(TWITCH_DRIVER_INFO.declarations, ["twitch.d.ts"]);
  assert.deepEqual(TWITCH_DRIVER_INFO.publicActing, [], "no Twitch function acts in public");
  assert.equal(
    TWITCH_DRIVER_INFO.summary,
    "Twitch-specific reach (viewer count, stream lifecycle, raids, follows, subs, cheers) is " +
      "available; anything specific to another platform is not."
  );
});

test("with no source, every method is a logged no-op — once", () => {
  const { driver, hooks } = makeDriver();

  assert.equal(driver.context.viewers.current(), null);
  assert.equal(driver.context.stream.status(), "unknown");
  driver.context.viewers.onChange(() => assert.fail("must not fire"));
  driver.context.events.onRaid(() => assert.fail("must not fire"));
  driver.context.stream.onOnline(() => assert.fail("must not fire"));

  assert.deepEqual(hooks.logs, [{ level: "warn", message: NO_SOURCE_MESSAGE }]);
});

test("events fan out per type from the single source subscription", () => {
  const source = new CountingSource();
  const { driver } = makeDriver(source);

  const raids: number[] = [];
  const cheers: number[] = [];
  const lifecycles: string[] = [];
  driver.context.events.onRaid((event) => raids.push(event.viewers));
  driver.context.events.onCheer((event) => cheers.push(event.bits));
  driver.context.stream.onOnline(() => lifecycles.push("online"));
  driver.context.stream.onOffline(() => lifecycles.push("offline"));

  source.emit({ type: "raid", from: "big", fromDisplayName: "Big", viewers: 12 });
  source.emit({
    type: "cheer",
    user: "rich",
    displayName: "Rich",
    bits: 300,
    message: "cheer300",
    anonymous: false,
  });
  source.emit({ type: "stream.online" });
  source.emit({ type: "raid", from: "small", fromDisplayName: "Small", viewers: 4 });
  source.emit({ type: "stream.offline" });

  assert.deepEqual(raids, [12, 4]);
  assert.deepEqual(cheers, [300]);
  assert.deepEqual(lifecycles, ["online", "offline"], "the lifecycle handlers take no argument");
  assert.equal(source.eventSubscriptions, 1, "one feed, not one per event type");
});

test("viewers.onChange delivers each poll raw, and current() reads the source", () => {
  const source = new CountingSource();
  const { driver } = makeDriver(source);

  const seen: number[] = [];
  driver.context.viewers.onChange((count) => seen.push(count));

  source.poll(5);
  source.poll(6);
  source.poll(null);

  assert.deepEqual(seen, [5, 6], "a null count is not a change");
  assert.equal(driver.context.viewers.current(), null, "current() reads the source");
});

test("every handler the platform calls is guarded and told its path", () => {
  const source = new CountingSource();
  const { driver, hooks } = makeDriver(source);

  driver.context.viewers.onChange(() => {});
  driver.context.stream.onOnline(() => {});
  driver.context.stream.onOffline(() => {});
  driver.context.events.onRaid(() => {});
  driver.context.events.onFollow(() => {});
  driver.context.events.onSubscribe(() => {});
  driver.context.events.onResub(() => {});
  driver.context.events.onGift(() => {});
  driver.context.events.onCheer(() => {});

  assert.deepEqual(hooks.guarded, [
    "The handler for twitch.viewers.onChange",
    "The handler for twitch.stream.onOnline",
    "The handler for twitch.stream.offline",
    "The handler for twitch.events.onRaid",
    "The handler for twitch.events.onFollow",
    "The handler for twitch.events.onSubscribe",
    "The handler for twitch.events.onResub",
    "The handler for twitch.events.onGift",
    "The handler for twitch.events.onCheer",
  ]);
});

test("dispose unsubscribes everything once, and a disposed driver answers nothing", () => {
  const source = new CountingSource();
  const { driver } = makeDriver(source);

  const seen: string[] = [];
  driver.context.events.onRaid(() => seen.push("raid"));
  driver.context.viewers.onChange(() => seen.push("viewers"));

  driver.dispose();
  driver.dispose();

  source.emit({ type: "raid", from: "big", fromDisplayName: "Big", viewers: 12 });
  source.poll(5);

  assert.deepEqual(seen, []);
  assert.equal(source.unsubscribed, 2, "the event feed and the viewer subscription");
});

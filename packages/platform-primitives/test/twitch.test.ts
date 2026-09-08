import assert from "node:assert/strict";
import { test } from "node:test";
import type { GoofCapability, LogLevel } from "@goofs/goof-sdk";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { createTwitchDirector } from "../src/twitch";

interface Harness {
  logs: { level: LogLevel; message: string }[];
  used: GoofCapability[];
}

function makeDirector(source?: SimulatedTwitchSource) {
  const h: Harness = { logs: [], used: [] };
  const handle = createTwitchDirector({
    source,
    useCapability: (name) => h.used.push(name),
    onLog: (level, message) => h.logs.push({ level, message }),
  });
  return { ...handle, h };
}

test("with no source injected, every method is a logged no-op — once", () => {
  const { context, h } = makeDirector();

  assert.equal(context.viewers.current(), null);
  assert.equal(context.stream.status(), "unknown");
  context.viewers.onChange(() => assert.fail("must not fire"));
  context.events.onRaid(() => assert.fail("must not fire"));

  assert.equal(
    h.logs.filter((l) => l.message.includes("before Twitch is connected")).length,
    1,
    "the warning is deduped like useCapability"
  );
  assert.ok(h.used.includes("twitch:viewers"));
  assert.ok(h.used.includes("twitch:events"));
});

test("events fan out per kind from the single source subscription", () => {
  const source = new SimulatedTwitchSource();
  const { context } = makeDirector(source);

  const raids: number[] = [];
  const cheers: number[] = [];
  context.events.onRaid((e) => raids.push(e.viewers));
  context.events.onCheer((e) => cheers.push(e.bits));

  source.raid({ viewers: 12 });
  source.cheer({ bits: 300 });
  source.raid({ viewers: 4 });

  assert.deepEqual(raids, [12, 4]);
  assert.deepEqual(cheers, [300]);
});

test("viewers.onChange delivers each poll raw, and current() tracks the latest", () => {
  const source = new SimulatedTwitchSource();
  const { context } = makeDirector(source);

  const seen: number[] = [];
  context.viewers.onChange((count) => seen.push(count));

  source.setViewers(5);
  source.setViewers(6);
  source.setViewers(4);

  assert.deepEqual(seen, [5, 6, 4], "no smoothing, no gating — the goof gets the numbers");
  assert.equal(context.viewers.current(), 4);
});

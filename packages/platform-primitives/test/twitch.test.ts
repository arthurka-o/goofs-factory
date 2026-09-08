import assert from "node:assert/strict";
import { test } from "node:test";
import type { ControlValue, GoofCapability, LogLevel } from "@goofs/goof-sdk";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { createTwitchDirector } from "../src/twitch";

interface Harness {
  logs: { level: LogLevel; message: string }[];
  used: GoofCapability[];
  controls: Map<string, ControlValue>;
  controlHandlers: Map<string, (v: ControlValue) => void>;
}

function makeDirector(source?: SimulatedTwitchSource) {
  const h: Harness = {
    logs: [],
    used: [],
    controls: new Map(),
    controlHandlers: new Map(),
  };
  const handle = createTwitchDirector({
    source,
    useCapability: (name) => h.used.push(name),
    onLog: (level, message) => h.logs.push({ level, message }),
    readControl: (id) => h.controls.get(id),
    onControlChange: (id, handler) => {
      h.controlHandlers.set(id, handler);
      return () => h.controlHandlers.delete(id);
    },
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

test("the gate crosses on the threshold and needs hysteresis to flip back", () => {
  const source = new SimulatedTwitchSource();
  const { context, h } = makeDirector(source);
  h.controls.set("threshold", 8000);

  const states: boolean[] = [];
  context.viewers.gate({ control: "threshold", direction: "above" }, (open) => states.push(open));

  assert.deepEqual(states, [], "no crossing yet — handler not called on subscribe below");

  source.setViewers(7900);
  assert.deepEqual(states, []);
  source.setViewers(8000);
  assert.deepEqual(states, [true], "crosses on the threshold");
  source.setViewers(7950);
  assert.deepEqual(states, [true], "within hysteresis (2% ≈ 160) — stays open");
  source.setViewers(7700);
  assert.deepEqual(states, [true, false], "past threshold - hysteresis — flips back");
});

test("the gate re-evaluates when the streamer edits the threshold control", () => {
  const source = new SimulatedTwitchSource();
  const { context, h } = makeDirector(source);
  h.controls.set("threshold", 8000);
  source.setViewers(5000);

  const states: boolean[] = [];
  context.viewers.gate({ control: "threshold", direction: "above" }, (open) => states.push(open));

  // Drop the threshold below the current count: the gate should open without the count moving.
  h.controls.set("threshold", 4000);
  h.controlHandlers.get("threshold")!(4000);
  assert.deepEqual(states, [true]);
});

test('direction "below" inverts the gate', () => {
  const source = new SimulatedTwitchSource();
  const { context, h } = makeDirector(source);
  h.controls.set("threshold", 100);

  const states: boolean[] = [];
  context.viewers.gate({ control: "threshold", direction: "below" }, (open) => states.push(open));

  source.setViewers(50);
  assert.deepEqual(states, [true], "below the threshold — open");
  source.setViewers(500);
  assert.deepEqual(states, [true, false]);
});

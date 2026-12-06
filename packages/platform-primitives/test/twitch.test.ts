import assert from "node:assert/strict";
import { test } from "node:test";
import type { LogLevel, TwitchContext } from "@goofs/goof-sdk";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { createTwitchIntegration, TWITCH_ABI } from "@goofs/twitch/abi";
import { createIntegrationNamespace } from "../src/dispatch";

interface Harness {
  logs: { level: LogLevel; message: string }[];
  used: string[];
}

function makeDirector(source?: SimulatedTwitchSource) {
  const h: Harness = { logs: [], used: [] };
  const onLog = (level: LogLevel, message: string) => h.logs.push({ level, message });
  const guard = <TArgs extends unknown[]>(_what: string, handler: (...args: TArgs) => unknown) =>
    (...args: TArgs): void => {
      handler(...args);
    };
  const handle = createIntegrationNamespace(
    createTwitchIntegration({ source, onLog }),
    { useCapability: (token) => h.used.push(token), onLog, guard }
  );
  return { context: handle.namespace as TwitchContext, dispose: handle.dispose, h };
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

/** The dotted path of every function in the built namespace. */
function functionPaths(node: unknown, prefix = ""): string[] {
  if (typeof node === "function") return [prefix];
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([segment, child]) =>
    functionPaths(child, prefix === "" ? segment : `${prefix}.${segment}`)
  );
}

/** The method the namespace installed at one dotted path. */
function methodAt(namespace: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (node, segment) => (node as Record<string, unknown> | undefined)?.[segment],
      namespace
    );
}

test("the namespace a goof is handed offers exactly the functions the ABI declares", () => {
  const { context, dispose } = makeDirector(new SimulatedTwitchSource());
  assert.deepEqual(functionPaths(context).sort(), Object.keys(TWITCH_ABI.functions).sort());
  dispose();
});

test("every function the ABI declares is answered by the integration", () => {
  const { context, dispose } = makeDirector(new SimulatedTwitchSource());
  for (const [name, fn] of Object.entries(TWITCH_ABI.functions)) {
    const method = methodAt(context, name) as (...args: unknown[]) => unknown;
    if (fn.kind === "subscribe") {
      assert.equal(typeof method(() => {}), "function", `${name} returned no unsubscribe`);
      continue;
    }
    assert.doesNotThrow(() => method(), `${name} threw`);
  }
  dispose();
});

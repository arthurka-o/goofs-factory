import assert from "node:assert/strict";
import { test } from "node:test";
import type { LogLevel, TwitchContext } from "@goofs/goof-sdk";
import { abiCapabilityTokens, type Integration, type IntegrationAbi } from "@goofs/goof-sdk/abi";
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
    { useCapability: (token) => h.used.push(token), guard }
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

/** A table with one `call` entry — no ABI in the tree declares one. */
const PROBE_ABI: IntegrationAbi = {
  id: "probe",
  label: "Probe",
  summary: "",
  declarations: [],
  functions: { "boom.call": { kind: "call" } },
};

/** A namespace over an integration whose `call` throws synchronously and whose `get` answers 42. */
function probe(abi: IntegrationAbi) {
  const guarded: string[] = [];
  const received: unknown[] = [];
  const integration: Integration = {
    abi,
    call: () => {
      throw new Error("the vendor said no");
    },
    get: () => 42,
    subscribe: (_name, handler) => {
      received.push(handler);
      return () => {};
    },
    dispose: () => {},
  };
  const handle = createIntegrationNamespace(integration, {
    useCapability: () => {},
    guard: <TArgs extends unknown[]>(what: string, handler: (...args: TArgs) => unknown) => {
      guarded.push(what);
      return (...args: TArgs): void => void handler(...args);
    },
  });
  return { handle, guarded, received };
}

test("a call whose implementation throws synchronously rejects, so a goof's .catch runs", async () => {
  const { handle } = probe(PROBE_ABI);
  const method = methodAt(handle.namespace, "boom.call") as (args?: unknown) => Promise<unknown>;
  // Called outside the assertion on purpose: a synchronous throw here is the defect.
  const promise = method();
  await assert.rejects(promise, /the vendor said no/);
});

test("a path segment named __proto__ is an own property, not the prototype", () => {
  const { handle } = probe({ ...PROBE_ABI, functions: { "__proto__.boom": { kind: "get" } } });
  const root = handle.namespace as Record<string, Record<string, unknown>>;
  assert.equal(Object.getPrototypeOf(root), Object.prototype);
  assert.equal(typeof root["__proto__"]["boom"], "function");
  assert.equal((root["__proto__"]["boom"] as () => unknown)(), 42);
});

test("the handler the integration receives is the guarded one, not the goof's", () => {
  const { handle, guarded, received } = probe(TWITCH_ABI);
  const raw = () => {};
  (methodAt(handle.namespace, "events.onRaid") as (handler: () => void) => unknown)(raw);
  assert.deepEqual(guarded, ["The handler for twitch.events.onRaid"]);
  assert.notEqual(received[0], raw);
});

test("the tokens the dispatcher charges are the ones the ABI offers", () => {
  const { context, dispose, h } = makeDirector(new SimulatedTwitchSource());
  for (const [name, fn] of Object.entries(TWITCH_ABI.functions)) {
    const method = methodAt(context, name) as (...args: unknown[]) => unknown;
    if (fn.kind === "subscribe") method(() => {});
    else method();
  }
  assert.deepEqual([...new Set(h.used)].sort(), [...abiCapabilityTokens(TWITCH_ABI)].sort());
  // Pinned literally as well: the dispatcher and `abiCapabilityTokens` read the same helper
  // now, so an assertion that only compares the two would still pass if the rule itself were
  // wrong.
  assert.deepEqual([...new Set(h.used)].sort(), ["twitch:events", "twitch:viewers"]);
  dispose();
});

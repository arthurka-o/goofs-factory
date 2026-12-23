import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waitFor } from "../../../e2e/lib/util.mjs";

export const runtimeChecks = [
  "start.assets", "start.disarmed", "controls.applied", "arm.a-only", "idle.wrong-chat",
  "match.countdown", "countdown.passive", "countdown.no-early-stop", "deadline.one-stop",
  "deadline.arm-consumed", "refusal.no-grant", "refusal.entered", "refusal.interrupted",
  "refusal.no-repeat", "refusal.restart",
];

async function noGrantVariant(desktop, goofId) {
  const fork = await desktop.rpc("goofs.fork", { goofId, newId: "qa-no-grant" });
  const path = join(fork.path, "goof.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.permissions = [];
  writeFileSync(path, JSON.stringify(manifest));
  // The granted contract expects a successful stop, so the denied fork needs its own acceptance.
  writeFileSync(join(fork.path, "logic.test.ts"), 'export const scenarios = [{id:"initial", steps:[{atMs:0, expect:[{path:"stops", equals:0}]}]}];');
  if (!(await desktop.rpc("goofs.validate", { goofId: fork.id })).ok) throw new Error("invalid no-grant fixture");
  return fork.id;
}

export async function exerciseRuntime({ desktop, goofId, check, instanceId: a }) {
  const rpc = (method, params = {}) => desktop.rpc(method, params);
  const stats = () => rpc("qa.obsStats");
  const state = async instanceId => (await rpc("instances.state", { instanceId })).state;
  const arm = (instanceId, armed) => rpc("instances.armStreamStop", { instanceId, armed });
  const configure = (instanceId, live = true) => rpc("instances.controls", {
    instanceId, controls: { set_game_phrase: "banana", set_live_mode: live },
  });
  const chat = (instanceId, body = "banana") => rpc("instances.event", {
    instanceId, event: { type: "chat", message: { author: "qa", body } },
  });
  const start = async (id, source = goofId) => {
    await rpc("instances.create", { goofId: source, id });
    await rpc("instances.start", { instanceId: id });
  };
  const armsMatch = (ids, expected) => waitFor(async () => {
    const { instances } = await rpc("ui.snapshot", { waitMs: 120 });
    return ids.every((id, i) => instances.find(row => row.id === id)?.streamStopArmed === expected[i]);
  }, { timeout: 5000, label: "arm state" }).catch(() => false);
  const asset = id => readFileSync(join(desktop.profile, "instances", id, "view.js"));
  const old = asset(a);
  await rpc("instances.stop", { instanceId: a });
  await rpc("instances.start", { instanceId: a });
  const b = "qa-b";
  await start(b);
  check("start.assets", !old.equals(asset(a)) && asset(a).equals(asset(b)));
  await rpc("obs.connect", { writeMode: "Live" });
  await rpc("qa.obsStats", { streaming: true });
  check("start.disarmed", await armsMatch([a, b], [false, false]));
  const configured = await configure(a);
  check("controls.applied", configured.controls.set_game_phrase === "banana" && configured.controls.set_live_mode === true);
  await arm(a, true);
  check("arm.a-only", await armsMatch([a, b], [true, false]));
  const idle = await chat(a, "bananas");
  check("idle.wrong-chat", idle.state.remaining === 0 && (await stats()).attempts === 0);

  const match = await chat(a);
  check("match.countdown", match.state.remaining === 5, 5, match.state.remaining);
  // Only passive reads after the match: a chat-driven tick loop must fail this checkpoint.
  const seen = [5];
  let observedAt = performance.now(), gap = 0;
  let early = false;
  await waitFor(async () => {
    const remaining = (await state(a)).remaining;
    gap = Math.max(gap, performance.now() - observedAt);
    observedAt = performance.now();
    if (remaining !== seen.at(-1)) seen.push(remaining);
    if (remaining > 0 && (await stats()).attempts > 0 && (await state(a)).remaining > 0) early = true;
    return remaining === 0;
  }, { timeout: 10000, interval: 60, label: "idle countdown" });
  if (gap >= 1000 && seen.length < 6) throw Object.assign(new Error("sample missed"), { code: "sampling_gap" });
  check("countdown.passive", seen.join() === "5,4,3,2,1,0", "5,4,3,2,1,0", seen.join());
  check("countdown.no-early-stop", !early);
  const end = await stats();
  check("deadline.one-stop", end.attempts === 1 && end.stops === 1, 1, end.stops);
  check("deadline.arm-consumed", await armsMatch([a], [false]));

  const denied = "qa-denied", disarm = "qa-disarm", off = "qa-off", stop = "qa-stop";
  await start(denied, await noGrantVariant(desktop, goofId));
  for (const id of [disarm, off, stop]) await start(id);
  for (const id of [b, denied, disarm, off, stop]) await configure(id, id !== off);
  const refusal = await arm(denied, true).then(() => null, error => error.code);
  check("refusal.no-grant", refusal === "goofs_denied", "goofs_denied", refusal);
  for (const id of [disarm, off, stop]) await arm(id, true);
  await rpc("qa.obsStats", { streaming: true });
  const cases = [a, b, denied, disarm, off, stop];
  const initial = [];
  for (const id of cases) initial.push((await chat(id)).state.remaining);
  check("refusal.entered", initial.every(n => n === 5), "5 for all cases", initial.join());
  await waitFor(async () => (await state(stop)).remaining === 4, { timeout: 3000, label: "pending stop" });
  const pending = (await state(disarm)).remaining;
  await arm(disarm, false);
  const beforeStop = (await state(stop)).remaining;
  await rpc("instances.stop", { instanceId: stop });
  await rpc("instances.start", { instanceId: stop });
  const frozen = (await state(stop)).remaining;
  check("refusal.interrupted", pending > 0 && beforeStop > 0 && await armsMatch([stop, disarm], [false, false]));
  await waitFor(async () => {
    for (const id of [a, b, denied, disarm, off]) if ((await state(id)).remaining !== 0) return false;
    return true;
  }, { timeout: 10000, interval: 80, label: "refusal deadlines" });
  const after = await stats();
  check("refusal.no-repeat", after.attempts === 1 && after.stops === 1, 1, after.attempts);
  check("refusal.restart", (await state(stop)).remaining === frozen && await armsMatch([stop], [false]));
}

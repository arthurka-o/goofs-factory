import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, tempDir, waitFor } from "../lib/util.mjs";

async function assertStable(desktop, field, expected, duration, label) {
  const deadline = performance.now() + duration;
  const sample = await waitFor(async () => {
    const value = (await stateOf(desktop, "timers"))[field];
    return value !== expected || performance.now() >= deadline ? { value } : null;
  }, { label, interval: 50, timeout: duration + 3000 });
  assertEqual(sample.value, expected, label);
}

async function stateOf(desktop, instanceId) {
  return (await desktop.rpc("instances.state", { instanceId })).state;
}

async function chat(desktop, instanceId, body) {
  return await desktop.rpc("instances.event", {
    instanceId,
    event: { type: "chat", message: { author: "e2e", body } },
  });
}

export default async function run() {
  const profile = tempDir("goofs-e2e-timers-");
  const desktop = await startDesktop({ profile });
  try {
    const dest = join(profile, "workspace", "goofs", "host-timers");
    mkdirSync(dest, { recursive: true });
    cpSync(join(repoRoot, "e2e", "fixtures", "host-timers"), dest, { recursive: true });

    const validation = await desktop.rpc("goofs.validate", { goofId: "host-timers" });
    assert(
      validation.ok === true,
      "the host-timers fixture validates: " + JSON.stringify(validation.report?.diagnostics ?? validation)
    );

    const scenario = await desktop.rpc("runner.scenario", { goofId: "host-timers" });
    assertEqual(scenario.results.length, 5, "every declared scenario ran");
    for (const result of scenario.results) {
      assert(
        result.ok === true,
        "scenario " + result.scenarioId + " passes: " + JSON.stringify(result.failures)
      );
      assertEqual(result.calls, [], "scenario " + result.scenarioId + " makes no outward binding call");
    }

    const created = await desktop.rpc("instances.create", { goofId: "host-timers", id: "timers" });
    assertEqual(created.status, "stopped", "the host-timers instance is created stopped");
    const started = await desktop.rpc("instances.start", { instanceId: "timers" });
    assertEqual(started.status, "running", "the host-timers instance runs");

    // One chat is the only input: every following observation is a passive state read.
    await chat(desktop, "timers", "once");
    const woke = await waitFor(async () => {
      const state = await stateOf(desktop, "timers");
      return state.oneShotFired === 1 ? state : null;
    }, { timeout: 8000, label: "one chat to wake the idle runner for its timer" });
    assertEqual(woke.lastTimerId, "once", "the timer event carries its id");
    assert(woke.lastTimerAt > 0, "the timer event carries its deadline");
    await assertStable(desktop, "oneShotFired", 1, 250, "a one-shot timer fires exactly once");

    await chat(desktop, "timers", "countdown");
    const countdown = await waitFor(async () => {
      const state = await stateOf(desktop, "timers");
      return state.remaining === 0 && state.countdownFired === 3 ? state : null;
    }, { timeout: 8000, label: "the countdown to reschedule itself down to zero" });
    assertEqual(countdown.countdownFired, 3, "each countdown timer fires once");
    assertEqual(countdown.remaining, 0, "the countdown state reaches zero");
    await assertStable(desktop, "countdownFired", 3, 250, "the countdown stops rescheduling at zero");

    await chat(desktop, "timers", "replace");
    const replaced = await waitFor(async () => {
      const state = await stateOf(desktop, "timers");
      return state.replaceFired === 1 ? state : null;
    }, { timeout: 8000, label: "the replaced timer to fire" });
    assertEqual(replaced.lastTimerId, "replace", "the replacement keeps the timer id");
    await assertStable(desktop, "replaceFired", 1, 400, "the replaced deadline never fires");

    await chat(desktop, "timers", "cancel");
    await assertStable(desktop, "cancelFired", 0, 350, "a cancelled timer never fires");

    await chat(desktop, "timers", "obs");
    const obs = await waitFor(async () => {
      const state = await stateOf(desktop, "timers");
      return state.obsScene ? state : null;
    }, { timeout: 8000, label: "the timer-driven OBS read to settle" });
    assertEqual(obs.obsScene, "simulated", "a timer-driven OBS read answers from the simulated host, never a real studio");

    await chat(desktop, "timers", "stale");
    assertEqual((await stateOf(desktop, "timers")).staleFired, 0, "the pending timer has not fired yet");
    const stopped = await desktop.rpc("instances.stop", { instanceId: "timers" });
    assertEqual(stopped.status, "stopped", "the instance stops with its timer pending");
    const restarted = await desktop.rpc("instances.start", { instanceId: "timers" });
    assertEqual(restarted.status, "running", "the instance restarts");
    assertEqual(restarted.state.staleFired, 0, "restart does not resurrect the pending timer");
    await assertStable(desktop, "staleFired", 0, 1300, "the stale wake never delivers after restart");
    await chat(desktop, "timers", "fresh");
    await waitFor(async () => {
      const state = await stateOf(desktop, "timers");
      return state.freshFired === 1 ? state : null;
    }, { timeout: 8000, label: "a timer scheduled after restart to fire" });
    await assertStable(desktop, "freshFired", 1, 250, "a timer after restart is still one-shot");

    let at = Date.now();
    const drive = text => desktop.rpc("instances.event", {
      instanceId: "timers", atMs: at, event: { type: "chat", user: "Viewer", text },
    });
    for (const name of ["bad-state", "full-budget"]) {
      const { state: armed } = await drive(name);
      at += 60000;
      const { state } = await drive("after");
      assertEqual([state.command, state.chatCount], ["after", armed.chatCount + 1], name + " leaves the next chat its own turn");
      assertEqual(state.lastTimerId, name === "bad-state" ? armed.lastTimerId : name, "only valid timer output is published");
    }
  } finally {
    await desktop.close();
  }
}

import { readFileSync } from "node:fs";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, waitFor } from "../lib/util.mjs";

function rssBytes(pid) {
  if (process.platform !== "linux") return null;
  try {
    const status = readFileSync("/proc/" + pid + "/status", "utf8");
    const match = status.match(/^VmRSS:\s+(\d+)\s+kB$/m);
    return match ? Number(match[1]) * 1024 : null;
  } catch {
    return null;
  }
}

function percentile(values, fraction) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * fraction));
  return sorted[index];
}

export default async function run() {
  const soakSeconds = Number(process.env.GOOFS_SOAK_SECONDS || "2");
  const started = Date.now();
  const desktop = await startDesktop();
  try {
    const startupMs = Date.now() - started;
    assert(startupMs < 30_000, "desktop startup stays inside the smoke budget: " + startupMs + "ms");
    const created = await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "perf-chat" });
    await desktop.rpc("instances.start", { instanceId: created.id });
    const warmup = 40;
    for (let index = 0; index < warmup; index += 1) {
      await desktop.rpc("instances.event", {
        instanceId: "perf-chat",
        event: { type: "chat", user: "perf", text: "!chaos 1" },
      });
    }
    const rssWarm = rssBytes(desktop.child.pid);
    const latencies = [];
    let events = warmup;
    for (let index = 0; index < 120; index += 1) {
      const begin = process.hrtime.bigint();
      await desktop.rpc("instances.event", {
        instanceId: "perf-chat",
        event: { type: "chat", user: "perf", text: "!chaos 1" },
      });
      latencies.push(Number(process.hrtime.bigint() - begin) / 1e6);
      events += 1;
    }
    const p95 = percentile(latencies, 0.95);
    assert(p95 < 250, "p95 event RPC stays under 250ms: " + p95.toFixed(1) + "ms");

    const soakDeadline = Date.now() + soakSeconds * 1000;
    let errors = 0;
    while (Date.now() < soakDeadline) {
      for (let index = 0; index < 10; index += 1) {
        try {
          await desktop.rpc("instances.event", {
            instanceId: "perf-chat",
            event: { type: "chat", user: "soak", text: "!chaos 1" },
          });
          events += 1;
        } catch {
          errors += 1;
        }
      }
    }
    assert(errors === 0, "the soak loop completes without RPC errors");
    const final = await desktop.rpc("instances.state", { instanceId: "perf-chat" });
    assert(final.state.commands === Math.min(999999, events), "every soaked event is accounted for in the runner state");
    assert(final.state.history.length <= 12 && final.state.trend.length <= 30, "the goof state stays inside its bounded history and trend limits");
    assert(final.state.meter >= 0 && final.state.meter <= 100, "the meter stays inside its contract bounds");

    const rssAfter = rssBytes(desktop.child.pid);
    if (rssWarm !== null && rssAfter !== null) {
      const growthMb = (rssAfter - rssWarm) / (1024 * 1024);
      assert(growthMb <= 160, "RSS growth during the soak stays bounded: " + growthMb.toFixed(1) + "MB");
    } else {
      console.log("perf-soak: RSS check skipped (no /proc on " + process.platform + ")");
    }
    console.log("perf-soak: startup=" + startupMs + "ms p95=" + p95.toFixed(1) + "ms events=" + events + " soak=" + soakSeconds + "s");

    const ticks = [];
    await desktop.rpc("instances.create", { goofId: "rps-battle-royale", id: "perf-rps" });
    await desktop.rpc("instances.start", { instanceId: "perf-rps" });
    for (let index = 0; index < 40; index += 1) {
      const begin = process.hrtime.bigint();
      await desktop.rpc("instances.event", { instanceId: "perf-rps", event: { type: "tick" } });
      ticks.push(Number(process.hrtime.bigint() - begin) / 1e6);
    }
    const tickP95 = percentile(ticks, 0.95);
    assert(tickP95 < 250, "p95 tick RPC stays under 250ms: " + tickP95.toFixed(1) + "ms");
    const health = await waitFor(async () => {
      const value = await desktop.rpc("service.status");
      return value && typeof value === "object" ? value : null;
    }, { timeout: 3000, interval: 100, label: "service status after perf loop" });
    assert(health && typeof health.url === "string", "the desktop service stays writable after the perf loop");
  } finally {
    await desktop.close();
  }
}

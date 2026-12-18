#!/usr/bin/env node
// Development watch loop: rebuilds goofs-desktop on source edits and restarts the app.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";

const repoRoot = resolve(new URL("..", import.meta.url).pathname);
const appArgs = process.argv.slice(2);
const watched = [
  "apps/desktop/src",
  "packages/protocol/rust/src",
  "packages/harness/prompts",
  "assets",
  "apps/desktop/Cargo.toml",
  "Cargo.toml",
].map((item) => join(repoRoot, item)).filter(existsSync);

const binary = join(repoRoot, "target", "debug", "goofs-factory");
const cargoEnv = {
  ...process.env,
  CARGO_HOME: process.env.CARGO_HOME || (existsSync("/target") ? "/target/cargo-home" : join(homedir(), ".cargo")),
  CARGO_PROFILE_DEV_DEBUG: process.env.CARGO_PROFILE_DEV_DEBUG || "0",
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "6",
  CARGO_INCREMENTAL: process.env.CARGO_INCREMENTAL || "1",
};

let app = null;
let stopping = false;
let restarting = false;

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function snapshot() {
  const entries = new Map();
  const visit = (path) => {
    let stats;
    try {
      stats = statSync(path);
    } catch {
      return;
    }
    if (stats.isDirectory()) {
      let names = [];
      try {
        names = readdirSync(path);
      } catch {
        return;
      }
      for (const name of names) {
        if (name === "target" || name === ".git" || name === "node_modules") continue;
        visit(join(path, name));
      }
      return;
    }
    if (stats.isFile()) entries.set(path, stats.mtimeMs + ":" + stats.size);
  };
  for (const root of watched) visit(root);
  return entries;
}

function differences(before, after) {
  const changed = [];
  for (const [path, stamp] of after) {
    if (before.get(path) !== stamp) changed.push(path);
  }
  for (const path of before.keys()) {
    if (!after.has(path)) changed.push(path);
  }
  return changed;
}

function stageResources() {
  const script = join(repoRoot, "scripts", "stage-resources.mjs");
  if (!existsSync(script)) return;
  const result = spawnSync(process.execPath, [script], {
    cwd: repoRoot,
    env: cargoEnv,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    console.error("dev: resource staging failed; using the existing resources");
  }
}

function build() {
  console.log("dev: building goofs-desktop...");
  const result = spawnSync("cargo", ["build", "-p", "goofs-desktop"], {
    cwd: repoRoot,
    env: cargoEnv,
    stdio: "inherit",
  });
  if (result.status !== 0) return false;
  stageResources();
  return true;
}

async function stopApp() {
  if (!app || app.exitCode !== null) {
    app = null;
    return;
  }
  const running = app;
  app = null;
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      try { running.kill("SIGKILL"); } catch {}
    }, 2000);
    running.once("exit", () => {
      clearTimeout(timer);
      resolveExit();
    });
    try { running.kill("SIGTERM"); } catch {
      clearTimeout(timer);
      resolveExit();
    }
  });
}

function startApp() {
  if (!existsSync(binary)) {
    console.error("dev: binary not found: " + binary);
    return;
  }
  const child = spawn(binary, appArgs, { cwd: repoRoot, env: process.env, stdio: "inherit" });
  app = child;
  child.once("exit", (code, signal) => {
    if (app === child) app = null;
    if (restarting || stopping) return;
    if (code !== 0 && signal === null) {
      console.error("dev: app exited with code " + code);
    }
    void shutdown(code ?? (signal ? 1 : 0));
  });
}

async function restart() {
  if (!build()) {
    console.error("dev: build failed; keeping the previous app running until the next edit");
    return;
  }
  restarting = true;
  await stopApp();
  startApp();
  restarting = false;
  console.log("dev: restarted");
}

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  await stopApp();
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

console.log("dev: watching " + watched.map((path) => relative(repoRoot, path)).join(", "));
if (build()) startApp();
else console.error("dev: initial build failed; fix the error and save to retry");

let baseline = snapshot();
while (!stopping) {
  await sleep(250);
  const current = snapshot();
  let changed = differences(baseline, current);
  if (changed.length === 0) continue;
  await sleep(180);
  const settled = snapshot();
  changed = Array.from(new Set(changed.concat(differences(current, settled))));
  baseline = settled;
  const preview = changed.slice(0, 3).map((path) => relative(repoRoot, path)).join(", ");
  const more = changed.length > 3 ? ` (+${changed.length - 3} more)` : "";
  console.log(`dev: changed ${preview}${more}`);
  await restart();
}

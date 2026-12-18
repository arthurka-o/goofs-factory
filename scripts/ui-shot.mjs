#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(new URL("..", import.meta.url).pathname);
const rawArgs = process.argv.slice(2);
function option(name, fallback) {
  const index = rawArgs.indexOf("--" + name);
  if (index === -1) return fallback;
  const value = rawArgs[index + 1];
  if (!value || value.startsWith("--")) throw new Error("--" + name + " needs a value");
  return value;
}
const scratchRoot = existsSync("/tmp/opencode") ? "/tmp/opencode/ui-shots" : join(tmpdir(), "goofs-ui-shots");
const outDir = resolve(option("out", join(scratchRoot, "latest")));
const sourceProfile = resolve(option("profile", join(homedir(), ".local", "share", "goofs-factory")));
const workProfile = resolve(option("work-profile", join(scratchRoot, "profile")));
const port = option("port", "41099");
const size = option("size", "1280x800");
const studioGoof = option("studio-goof", "Chat Chaos Meter");
const settingsQueries = {
  "settings-general": "settings: general",
  "settings-appearance": "settings: appearance",
  "settings-shortcuts": "settings: shortcuts",
  "settings-twitch": "settings: twitch",
  "settings-obs": "settings: obs",
  "settings-models": "settings: models & voice",
  "settings-updates": "settings: server & updates",
  "settings-extensions": "settings: extensions",
  "settings-service": "settings: local service",
  "settings-workspace": "settings: workspace",
};
const queries = {
  dashboard: null,
  library: "go to library",
  studio: studioGoof,
  customize: "go to customize ai",
  attention: "go to needs attention",
  ...settingsQueries,
};
const allScreens = Object.keys(queries);
const requested = option("screens", "all");
const screens = requested === "all" ? allScreens : requested.split(",").map((name) => name.trim()).filter(Boolean);
for (const name of screens) {
  if (!(name in queries)) throw new Error("unknown screen: " + name + " (known: " + allScreens.join(", ") + ")");
}

const cargoEnv = {
  ...process.env,
  CARGO_HOME: process.env.CARGO_HOME || (existsSync("/target") ? "/target/cargo-home" : join(homedir(), ".cargo")),
  CARGO_PROFILE_DEV_DEBUG: "0",
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "4",
  CARGO_INCREMENTAL: "0",
};
const binary = process.env.GOOFS_DESKTOP_BIN || join(repoRoot, "target", "debug", "goofs-factory");
if (process.env.GOOFS_UI_SHOT_NO_BUILD !== "1") {
  const built = spawnSync("cargo", ["build", "-p", "goofs-desktop", "--no-default-features", "--features", "headless,test-tooling,rune-ui,tooling"], {
    cwd: repoRoot, env: cargoEnv, stdio: "inherit",
  });
  if (built.status !== 0) throw new Error("building the desktop binary failed");
}
if (!existsSync(binary)) throw new Error("desktop binary not found: " + binary);

mkdirSync(outDir, { recursive: true });
if (rawArgs.includes("--refresh-profile") || !existsSync(join(workProfile, "service.json"))) {
  if (!existsSync(join(sourceProfile, "service.json"))) throw new Error("profile not found: " + sourceProfile);
  rmSync(workProfile, { recursive: true, force: true });
  mkdirSync(workProfile, { recursive: true });
  cpSync(sourceProfile, workProfile, { recursive: true, verbatimSymlinks: true });
}

function writeScript(name, query) {
  const path = join(outDir, name + ".script.json");
  const events = query
    ? [
        { t: 0.1, type: "key", name: "k", cmd: true },
        { t: 0.4, focus_key: "palette.input" },
        { t: 0.5, type: "type", text: query },
        { t: 1.0, type: "key", name: "Enter" },
        { t: 1.5, type: "move", x: 2, y: 2 },
      ]
    : [
        { t: 0.1, type: "move", x: 1, y: 1 },
        { t: 1.5, type: "move", x: 2, y: 2 },
      ];
  writeFileSync(path, JSON.stringify(events, null, 2));
  return path;
}

function compress(rawPath, finalPath) {
  const result = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", rawPath, "-compression_level", "100", finalPath], { encoding: "utf8" });
  if (result.status === 0 && existsSync(finalPath)) {
    rmSync(rawPath, { force: true });
    return;
  }
  renameSync(rawPath, finalPath);
}

const outputs = [];
for (const name of screens) {
  const scriptPath = writeScript(name, queries[name]);
  const rawPath = join(outDir, name + ".raw.png");
  const finalPath = join(outDir, name + ".png");
  rmSync(rawPath, { force: true });
  const runArgs = ["--profile", workProfile, "--port", port, "--", "--snap", rawPath, "--size", size, "--settle", "--script", scriptPath];
  const result = spawnSync(binary, runArgs, { cwd: repoRoot, env: cargoEnv, encoding: "utf8", timeout: 120000 });
  if (result.status !== 0 || !existsSync(rawPath)) {
    throw new Error("capture failed for " + name + ": " + String(result.stderr || result.stdout).slice(-1200));
  }
  compress(rawPath, finalPath);
  if (scriptPath) rmSync(scriptPath, { force: true });
  outputs.push(finalPath);
  console.log(finalPath);
}

#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { assertWorkProfile, copyProfile, defaultProfileDir } from "./debug/desktop.mjs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(new URL("..", import.meta.url).pathname);

export const settingsQueries = {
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

export function shotQueries(studioGoof = "Chat Chaos Meter") {
  return {
    dashboard: null,
    library: "go to library",
    studio: studioGoof,
    attention: "go to needs attention",
    ...settingsQueries,
  };
}

export function cargoEnv() {
  return {
    ...process.env,
    CARGO_HOME: process.env.CARGO_HOME || (existsSync("/target") ? "/target/cargo-home" : join(homedir(), ".cargo")),
    CARGO_PROFILE_DEV_DEBUG: "0",
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "4",
    CARGO_INCREMENTAL: "0",
  };
}

export function shotBinary() {
  const target = resolve(repoRoot, process.env.CARGO_TARGET_DIR || "target");
  const binary = process.env.GOOFS_DESKTOP_BIN || join(target, "debug", "goofs-factory");
  if (process.env.GOOFS_UI_SHOT_NO_BUILD !== "1") {
    const built = spawnSync("cargo", ["build", "-p", "goofs-desktop", "--no-default-features", "--features", "headless,test-tooling,rune-ui,tooling"], {
      cwd: repoRoot, env: cargoEnv(), stdio: "inherit",
    });
    if (built.status !== 0) throw new Error("building the desktop binary failed");
  }
  if (!existsSync(binary)) throw new Error("desktop binary not found: " + binary);
  return binary;
}

export function shotScriptEvents(query) {
  if (!query) {
    return [
      { t: 0.1, type: "move", x: 1, y: 1 },
      { t: 1.5, type: "move", x: 2, y: 2 },
    ];
  }
  return [
    { t: 0.1, type: "key", name: "k", cmd: true },
    { t: 0.4, focus_key: "palette.input" },
    { t: 0.5, type: "type", text: query },
    { t: 1.0, type: "key", name: "Enter" },
    { t: 1.5, type: "move", x: 2, y: 2 },
  ];
}

export function writeShotScript(outDir, name, events) {
  const path = join(outDir, name + ".script.json");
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

export function captureShot(options) {
  const outDir = resolve(options.outDir);
  const name = options.name;
  const workProfile = resolve(options.profile);
  assertWorkProfile(workProfile);
  const size = options.size ?? "1280x800";
  const binary = options.binary ?? shotBinary();
  const env = { ...cargoEnv(), ...(options.env ?? {}) };
  env.GOOFS_WORKSPACE = join(workProfile, "workspace");
  mkdirSync(outDir, { recursive: true });
  const scriptPath = writeShotScript(outDir, name, options.events ?? shotScriptEvents(options.query));
  const rawPath = join(outDir, name + ".raw.png");
  const finalPath = join(outDir, name + ".png");
  rmSync(rawPath, { force: true });
  const runArgs = [
    "--profile", workProfile,
    "--port", String(options.port ?? (options.testMode ? 0 : "41099")),
    ...(options.testMode ? ["--test-mode"] : []),
    "--", "--snap", rawPath, "--size", size, "--settle", "--script", scriptPath,
  ];
  const result = spawnSync(binary, runArgs, { cwd: repoRoot, env, encoding: "utf8", timeout: options.timeout ?? 120000 });
  if (result.status !== 0 || !existsSync(rawPath)) {
    rmSync(scriptPath, { force: true });
    throw new Error("capture failed for " + name + ": " + String(result.stderr || result.stdout).slice(-1200));
  }
  compress(rawPath, finalPath);
  rmSync(scriptPath, { force: true });
  return finalPath;
}

export function runCli(rawArgs = process.argv.slice(2)) {
  function option(name, fallback) {
    const index = rawArgs.indexOf("--" + name);
    if (index === -1) return fallback;
    const value = rawArgs[index + 1];
    if (!value || value.startsWith("--")) throw new Error("--" + name + " needs a value");
    return value;
  }
  const scratchRoot = existsSync("/tmp/opencode") ? "/tmp/opencode/ui-shots" : join(tmpdir(), "goofs-ui-shots");
  const outDir = resolve(option("out", join(scratchRoot, "latest")));
  const sourceProfile = resolve(option("profile", defaultProfileDir()));
  const workProfile = resolve(option("work-profile", join(scratchRoot, "profile")));
  assertWorkProfile(workProfile, sourceProfile);
  const port = option("port", "41099");
  const size = option("size", "1280x800");
  const studioGoof = option("studio-goof", "Chat Chaos Meter");
  const queries = shotQueries(studioGoof);
  const allScreens = Object.keys(queries);
  const requested = option("screens", "all");
  const screens = requested === "all" ? allScreens : requested.split(",").map((name) => name.trim()).filter(Boolean);
  for (const name of screens) {
    if (!(name in queries)) throw new Error("unknown screen: " + name + " (known: " + allScreens.join(", ") + ")");
  }
  const binary = shotBinary();
  mkdirSync(outDir, { recursive: true });
  if (rawArgs.includes("--refresh-profile") || !existsSync(join(workProfile, "service.json"))) {
    if (!existsSync(join(sourceProfile, "service.json"))) throw new Error("profile not found: " + sourceProfile);
    const marker = join(workProfile, ".goofs-ui-shot");
    if (existsSync(workProfile) && readdirSync(workProfile).length && !lstatSync(marker, { throwIfNoEntry: false })?.isFile()) {
      throw new Error("refusing to refresh an unowned directory; choose an empty --work-profile");
    }
    rmSync(workProfile, { recursive: true, force: true });
    mkdirSync(workProfile, { recursive: true });
    copyProfile(sourceProfile, workProfile);
    writeFileSync(marker, "", { flag: "wx" });
  }
  const outputs = [];
  for (const name of screens) {
    const finalPath = captureShot({
      binary,
      profile: workProfile,
      outDir,
      name,
      query: queries[name],
      size,
      port,
      timeout: 120000,
    });
    outputs.push(finalPath);
    console.log(finalPath);
  }
  return outputs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}

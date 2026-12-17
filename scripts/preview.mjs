#!/usr/bin/env node
import { spawn } from "node:child_process";
import { resolve } from "node:path";
const root = resolve(new URL("..", import.meta.url).pathname);
const args = ["run", "-p", "goofs-desktop", "--no-default-features", "--features", "headless", "--", "--headless", "--print-url"];
if (process.argv.includes("--live")) args.splice(args.indexOf("--print-url") + 1, 0, "--live");
const env = {
  ...process.env,
  CARGO_HOME: process.env.CARGO_HOME || "/target/cargo-home",
  CARGO_PROFILE_DEV_DEBUG: "0",
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "1",
  CARGO_INCREMENTAL: "0",
};
const child = spawn("cargo", args, { cwd: root, env, stdio: "inherit" });
process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", (code) => process.exit(code ?? 0));

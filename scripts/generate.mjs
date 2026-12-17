#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
const args = process.argv.slice(2);
const script = resolve("packages/protocol/scripts/generate.mjs");
if (!existsSync(script)) {
  if (args.includes("--check")) {
    console.error("packages/protocol/scripts/generate.mjs missing");
    process.exit(1);
  }
  console.error("protocol generator not implemented yet");
  process.exit(1);
}
const r = spawnSync(process.execPath, [script, ...args], { stdio: "inherit" });
process.exit(r.status ?? 1);

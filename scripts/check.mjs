#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
const changed = process.argv.includes("--changed");
const run = (cmd, args, opts = {}) => {
  console.log("$ " + cmd + " " + args.join(" "));
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if ((r.status ?? 1) !== 0) process.exit(r.status ?? 1);
};
run(process.execPath, ["scripts/generate.mjs", "--check"]);
run(process.execPath, ["scripts/guardrails/run.mjs"]);
run(process.execPath, ["scripts/release-notes.mjs", "e2e/fixtures/changelog.json"]);
if (existsSync("node_modules/.bin/tsc")) {
  const tsconfigs = ["packages/protocol/tsconfig.json", "packages/goof-sdk/tsconfig.json", "packages/harness/tsconfig.json", "packages/overlay-primitives/tsconfig.json", "packages/overlay-runtime/tsconfig.json", "e2e/tsconfig.json"].filter(existsSync);
  for (const t of tsconfigs) run(process.execPath, ["node_modules/typescript/bin/tsc", "-p", t, "--noEmit"]);
} else {
  console.log("tsc not installed; run pnpm install to enable TypeScript checks");
}
if (changed) {
  const r = spawnSync("git", ["diff", "--name-only", "HEAD"], { encoding: "utf8" });
  console.log("changed files: " + r.stdout.trim().split("\n").filter(Boolean).length);
}
if (process.argv.includes("--quick")) {
  run("cargo", ["fmt", "--all", "--", "--check"]);
} else {
  run("bash", ["scripts/check-rust.sh"]);
}

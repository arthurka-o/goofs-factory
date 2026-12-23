#!/usr/bin/env node
import { readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ensureDesktopBuilt } from "./lib/desktop.mjs";

const root = resolve(new URL("..", import.meta.url).pathname);
const flowsDir = join(root, "e2e/flows");
const filter = process.argv[2];
const flows = existsSync(flowsDir) ? readdirSync(flowsDir).filter(f => f.endsWith(".mjs")).sort() : [];
const selected = filter ? flows.filter(f => f === filter + ".mjs" || f.includes(filter)) : flows;
if (!selected.length) {
  console.error("No e2e flows matched " + (filter ?? "*"));
  process.exit(1);
}
const build = process.env.GOOFS_E2E_NO_BUILD !== "1" && selected.some(f => f !== "server.mjs");
if (build) ensureDesktopBuilt();
let failed = 0;
for (const file of selected) {
  const path = join(flowsDir, file);
  const started = Date.now();
  console.log("===> " + file);
  try {
    const mod = await import(pathToFileURL(path).href);
    if (typeof mod.default !== "function") throw new Error("flow must export default async function");
    const limit = Number(process.env.GOOFS_E2E_FLOW_TIMEOUT_MS || 300_000);
    let timer;
    try {
      await Promise.race([
        mod.default(),
        new Promise((_, rej) => {
          timer = setTimeout(() => rej(new Error("flow timed out after " + Math.round(limit / 1000) + "s")), limit);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    console.log("PASS " + file + " (" + (Date.now() - started) + "ms)");
  } catch (error) {
    failed++;
    console.error("FAIL " + file + ": " + (error?.stack || error));
  }
}
if (failed) process.exit(1);

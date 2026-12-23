#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
const dir = "scripts/guardrails";
const files = readdirSync(dir).filter(f => f.endsWith(".mjs") && f !== "run.mjs").sort();
let failed = false;
for (const f of files) {
  console.log("==> " + f);
  const r = spawnSync(process.execPath, [join(dir, f)], { stdio: "inherit" });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);

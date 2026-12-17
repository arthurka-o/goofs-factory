#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const script = resolve(here, "generate.ts")
const result = spawnSync(process.execPath, ["--experimental-strip-types", script, ...process.argv.slice(2)], {
  stdio: "inherit",
})
process.exit(result.status ?? 1)

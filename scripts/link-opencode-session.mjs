#!/usr/bin/env node
// Writes the OpenCode session that receives Goofs Factory error reports.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const session = (process.argv[2] || process.env.OPENCODE_SESSION_ID || "").trim();
if (!session) {
  console.error("link-opencode-session: pass a session id or run from an OpenCode session");
  process.exit(1);
}
const repoRoot = resolve(new URL("..", import.meta.url).pathname);
const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
const target = join(configHome, "goofs-factory", "opencode.json");
mkdirSync(dirname(target), { recursive: true });
writeFileSync(
  target,
  JSON.stringify({ session, directory: repoRoot, delivery: "steer" }, null, 2) + "\n",
);
chmodSync(target, 0o600);
console.log(target);

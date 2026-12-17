import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const fail = (m) => { console.error("boundaries: " + m); process.exit(1); };
if (existsSync("apps/desktop/package.json")) fail("apps/desktop must not have a Node package.json");
function hasTs(dir) {
  if (!existsSync(dir)) return false;
  for (const name of readdirSync(dir)) {
    if (["node_modules", "target", "dist"].includes(name)) continue;
    const p = join(dir, name);
    try {
      if (statSync(p).isDirectory()) { if (hasTs(p)) return true; }
      else if (/\.(ts|tsx)$/.test(name)) return true;
    } catch {}
  }
  return false;
}
if (hasTs("apps/desktop/src") || hasTs("apps/server/src")) fail("Rust app workspaces must not contain TypeScript source");
const ws = existsSync("pnpm-workspace.yaml") ? readFileSync("pnpm-workspace.yaml", "utf8") : "";
if (/apps\/desktop/.test(ws)) fail("apps/desktop must be excluded from pnpm workspace");
if (existsSync("packages/goof-sdk/package.json")) {
  const pkg = JSON.parse(readFileSync("packages/goof-sdk/package.json", "utf8"));
  if (JSON.stringify(pkg.dependencies ?? {}).match(/node:|fs|path/)) fail("goof-sdk must be browser-importable");
}
if (existsSync("packages/harness/package.json")) {
  const raw = readFileSync("packages/harness/package.json", "utf8");
  for (const b of ["openai", "anthropic", "@google/generative-ai", "@anthropic-ai"]) if (raw.includes(b)) fail("harness has vendor networking dep: " + b);
}
for (const f of ["packages/overlay-runtime/src/shell.ts", "packages/overlay-runtime/src/scene.ts", "packages/overlay-runtime/src/sandbox.ts"]) {
  if (!existsSync(f)) continue;
  const s = readFileSync(f, "utf8");
  if (/from ["']node:/.test(s)) fail(f + " imports node builtin");
  if (/\beval\(|new Function\(/.test(s)) fail(f + " uses dynamic code execution");
}
console.log("boundaries: ok");

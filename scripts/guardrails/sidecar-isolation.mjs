import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
const fail = (m) => { console.error("sidecar-isolation: " + m); process.exit(1); };
const srcDir = "packages/harness/src";
if (existsSync(srcDir)) {
  for (const f of readdirSync(srcDir)) {
    if (!/\.(ts|mjs|js)$/.test(f)) continue;
    const s = readFileSync(join(srcDir, f), "utf8");
    if (/from\s+["']node:(child_process|net|http|https|dgram|tls|dns)["']/.test(s)) fail(f + " imports network/process builtin");
    if (/\bawait\s+fetch\s*\(|\bnew\s+WebSocket\s*\(\s*["']wss?:/.test(s)) fail(f + " calls network API");
  }
}
if (existsSync("packages/harness/package.json")) {
  const p = JSON.parse(readFileSync("packages/harness/package.json", "utf8"));
  for (const dep of Object.keys(p.dependencies ?? {})) {
    if (/openai|anthropic|google|axios|got|undici/.test(dep)) fail("vendor/network dependency " + dep);
  }
}
const desktopCargo = "apps/desktop/Cargo.toml";
if (existsSync(desktopCargo)) {
  const s = readFileSync(desktopCargo, "utf8");
  const def = s.match(/^default\s*=\s*\[(.*)\]/m);
  if (def && /test-tooling/.test(def[1])) fail("default desktop feature enables test-tooling");
}
console.log("sidecar-isolation: ok");

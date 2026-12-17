import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
const EXPECTED = "ea3b36fa0ac1277c6a35733481398c9e045311f8";
const revs = new Set();
function walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if ([".git", "node_modules", "target", "dist", ".agent-tmp"].includes(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (name === "Cargo.toml" || name === "Cargo.lock") {
      const s = readFileSync(p, "utf8");
      if (p.endsWith("Cargo.toml") && /anomalyco\/rune/.test(s)) {
        for (const m of s.matchAll(/rev\s*=\s*"([0-9a-f]{40})"/g)) revs.add(m[1]);
      }
    }
  }
}
walk(".");
if (revs.size !== 1 || !revs.has(EXPECTED)) {
  console.error("one-rune-rev: expected one Rune rev " + EXPECTED + ", found " + [...revs].join(", "));
  process.exit(1);
}
console.log("one-rune-rev: ok");

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
const roots = ["apps/desktop", "apps/server", "packages"];
const forbiddenRust = [/^\s*#\[test\]/, /^\s*#\[cfg\(test\)\]/];
const bad = [];
function walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "target" || name === "dist" || name === "generated" || name === "resources") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (name.endsWith(".rs")) {
      const lines = readFileSync(p, "utf8").split("\n");
      lines.forEach((l, i) => { if (forbiddenRust.some(r => r.test(l))) bad.push(relative(".", p) + ":" + (i + 1)); });
    } else if (name.endsWith(".test.ts") || name.endsWith(".test.tsx") || name.endsWith(".spec.ts")) {
      bad.push(relative(".", p));
    }
  }
}
for (const r of roots) walk(r);
if (bad.length) { console.error("Repository unit tests are forbidden (scenario/e2e tests only):\n" + bad.join("\n")); process.exit(1); }
console.log("no-generated-unit-tests: ok");

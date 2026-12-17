import { readdirSync, statSync, readFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
const bad = [];
function walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if ([".git", "node_modules", "target", "dist", ".agent-tmp", "data"].includes(name)) continue;
    const p = join(dir, name); const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (name === ".env" || name === ".env.local") bad.push(relative(".", p));
    else if (st.size < 2_000_000 && /\.(ts|tsx|js|mjs|rs|json|toml|md|yml|yaml)$/.test(name)) {
      const s = readFileSync(p, "utf8");
      if (/(?:sk|rk)_live_[A-Za-z0-9]{12,}/.test(s) || /-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----/.test(s)) bad.push(relative(".", p));
    }
  }
}
walk(".");
if (bad.length) { console.error("secret-like files/strings:\n" + bad.join("\n")); process.exit(1); }
console.log("no-secrets: ok");

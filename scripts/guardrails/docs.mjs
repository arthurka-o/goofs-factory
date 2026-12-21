import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

// Documentation is deliberate: add a file here only when it holds facts code cannot.
const allowed = new Set([
  "README.md",
  "AGENTS.md",
  ".opencode/skills/goofs-dev/SKILL.md",
  ".opencode/skills/goofs-qa/SKILL.md",
  "apps/desktop/AGENTS.md",
  "packages/goof-sdk/AGENTS.md",
  "packages/harness/AGENTS.md",
  "packages/overlay-primitives/AGENTS.md",
  "docs/Business Model.md",
  "docs/CI Workflows.md",
  "docs/Creation Flow Plan.md",
  "docs/Desktop Plan.md",
  "docs/Goof Catalog.md",
  "docs/Implementation Contracts.md",
  "docs/OpenCode Design Reference.md",
  "docs/Product Principles.md",
  "docs/Prompt and Model Architecture Plan.md",
  "docs/Testing and Debugging Plan.md",
  "docs/Vision.md",
]);
const prompts = "packages/harness/prompts/";
const skip = new Set([".git", "node_modules", "target", "dist", "resources", "build", ".agent-tmp", "data", "generated"]);
const bad = [];

function walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path);
    else if (/\.(md|markdown)$/i.test(name)) check(path);
  }
}

function check(path) {
  const rel = relative(".", path).split(sep).join("/");
  if (!allowed.has(rel) && !rel.startsWith(prompts)) bad.push("unlisted markdown: " + rel);
}

walk(".");
if (bad.length) {
  console.error("Documentation files are allowlisted in scripts/guardrails/docs.mjs.\n" +
    "Put durable decisions in an existing doc; update the allowlist deliberately only for docs code cannot replace:\n" +
    bad.join("\n"));
  process.exit(1);
}
console.log("docs: ok");

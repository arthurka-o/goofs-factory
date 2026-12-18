import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

const roots = ["apps", "packages", "scripts", "e2e"];
const skip = new Set(["node_modules", "dist", "target", "resources", "generated", "build"]);
const extensions = [".rs", ".ts", ".tsx", ".mjs", ".js"];
const comment = /^(\s*)(\/\/!|\/\/\/|\/\/)(?:\s?(.*))$/;
const bad = [];

function walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path);
    else if (extensions.some((ext) => name.endsWith(ext))) {
      scan(path);
      scanBlocks(path);
    }
  }
}

function scan(path) {
  const lines = readFileSync(path, "utf8").split("\n");
  let i = 0;
  while (i < lines.length) {
    const match = lines[i].match(comment);
    if (!match) {
      i += 1;
      continue;
    }
    const block = [lines[i]];
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j].match(comment);
      if (!next || next[1] !== match[1] || next[2] !== match[2]) break;
      block.push(lines[j]);
      j += 1;
    }
    const size = block.reduce((sum, line) => sum + line.length, 0);
    if (block.length > 2 || size > 200) {
      bad.push(relative(".", path) + ":" + (i + 1) + " (" + block.length + " lines, " + size + " chars)");
    }
    i = j;
  }
}

function scanBlocks(path) {
  const lines = readFileSync(path, "utf8").split("\n");
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trimStart().startsWith("/*")) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < lines.length && !lines[j].includes("*/")) j += 1;
    if (j >= lines.length) {
      i += 1;
      continue;
    }
    const block = lines.slice(i, j + 1).join("\n");
    if (j - i + 1 > 2 || block.length > 200) {
      bad.push(relative(".", path) + ":" + (i + 1) + " (" + (j - i + 1) + " lines, " + block.length + " chars)");
    }
    i = j + 1;
  }
}

for (const root of roots) walk(root);
if (bad.length) {
  console.error("Comment blocks must be at most two lines and 200 characters:\n" + bad.join("\n"));
  process.exit(1);
}
console.log("comment-length: ok");

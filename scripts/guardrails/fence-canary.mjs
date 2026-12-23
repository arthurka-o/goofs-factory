#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const fail = (message) => {
  console.error("fence-canary: " + message);
  process.exit(1);
};
const RUNE_REV = "ea3b36fa0ac1277c6a35733481398c9e045311f8";

const catalog = "apps/desktop/src/rune_ui/locales/ru/common.json";
const cleanFiles = {
  "apps/desktop/src/rune_ui/i18n.rs": 'include_str!("locales/ru/common.json")\n',
  [catalog]: JSON.stringify({ "Open {}": "Открыть {}" }, null, 2) + "\n",
  "Cargo.toml": '[workspace.dependencies]\nrune = { git = "https://github.com/anomalyco/rune", rev = "' + RUNE_REV + '" }\n',
  "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
  "README.md": "# Clean control\n",
  "apps/desktop/Cargo.toml": '[features]\ndefault = ["rune-ui"]\n',
  "apps/desktop/src/lib.rs": "// Clean control.\npub fn ok() {}\n",
  "apps/server/src/lib.rs": "pub fn ok() {}\n",
  "packages/goof-sdk/package.json": '{"name":"goof-sdk","dependencies":{}}\n',
  "packages/harness/package.json": '{"name":"harness","dependencies":{}}\n',
  "packages/harness/src/index.ts": "export const ok = true;\n",
  "packages/overlay-runtime/src/shell.ts": "export const shell = true;\n",
  "packages/overlay-runtime/src/sandbox.ts": "export const sandbox = true;\n",
  "packages/overlay-runtime/src/scene.ts": "export const scene = true;\n",
};

const guardrailPlants = {
  "field-centering.mjs": [
    { name: "raw textbox", files: { "apps/desktop/src/rune_ui/raw.rs": "text_input(edit, UI).single_line().h(28.)" }, message: "use widgets::field" },
    { name: "field height override", files: { "apps/desktop/src/rune_ui/custom.rs": 'field(p, s.input("key"), label).key("key").h(34.)' }, message: "pass the height" },
    { name: "missing centering", files: { "apps/desktop/src/rune_ui/widgets.rs": "text_input(edit, MD).min_h(56.); text_input(edit, style).single_line().h(height)" }, message: "Center the Rune line box" },
  ],
  "locales.mjs": [
    { name: "missing placeholder", files: { [catalog]: JSON.stringify({ "Open {}": "Открыть" }, null, 2) + "\n" }, message: "preserve placeholders" },
  ],
  "boundaries.mjs": [
    { name: "desktop package.json", files: { "apps/desktop/package.json": "{}\n" }, message: "apps/desktop must not have a Node package.json" },
    { name: "desktop TypeScript", files: { "apps/desktop/src/main.ts": "export const bad = true;\n" }, message: "Rust app workspaces must not contain TypeScript source" },
    { name: "workspace includes desktop", files: { "pnpm-workspace.yaml": 'packages:\n  - "apps/desktop"\n' }, message: "apps/desktop must be excluded from pnpm workspace" },
    { name: "sdk node dependency", files: { "packages/goof-sdk/package.json": '{"name":"goof-sdk","dependencies":{"node:fs":"1"}}\n' }, message: "goof-sdk must be browser-importable" },
    { name: "harness vendor dependency", files: { "packages/harness/package.json": '{"name":"harness","dependencies":{"openai":"1"}}\n' }, message: "harness has vendor networking dep: openai" },
    { name: "overlay node import", files: { "packages/overlay-runtime/src/shell.ts": 'import fs from "node:fs";\nexport const shell = fs;\n' }, message: "packages/overlay-runtime/src/shell.ts imports node builtin" },
    { name: "overlay dynamic code", files: { "packages/overlay-runtime/src/scene.ts": "export const scene = eval('1');\n" }, message: "packages/overlay-runtime/src/scene.ts uses dynamic code execution" },
  ],
  "comment-length.mjs": [
    { name: "three line comment", files: { "apps/desktop/src/lib.rs": "// one\n// two\n// three\npub fn ok() {}\n" }, message: "Comment blocks must be at most two lines and 200 characters" },
    { name: "long comment block", files: { "apps/desktop/src/lib.rs": "// " + "x".repeat(110) + "\n// " + "y".repeat(110) + "\npub fn ok() {}\n" }, message: "Comment blocks must be at most two lines and 200 characters" },
    { name: "long block comment", files: { "apps/desktop/src/lib.rs": "/**\n * one\n * two\n */\npub fn ok() {}\n" }, message: "Comment blocks must be at most two lines and 200 characters" },
  ],
  "docs.mjs": [
    { name: "unlisted markdown", files: { "New Plan.md": "# New plan\n" }, message: "unlisted markdown: New Plan.md" },
  ],
  "no-generated-unit-tests.mjs": [
    { name: "rust test", files: { "apps/desktop/src/lib.rs": "#[test]\nfn planted() {}\n" }, message: "Repository unit tests are forbidden (scenario/e2e tests only)" },
    { name: "rust cfg test", files: { "apps/server/src/lib.rs": "#[cfg(test)]\nmod planted {}\n" }, message: "Repository unit tests are forbidden (scenario/e2e tests only)" },
    { name: "test TypeScript", files: { "packages/harness/src/planted.test.ts": "export const planted = true;\n" }, message: "Repository unit tests are forbidden (scenario/e2e tests only)" },
    { name: "spec TypeScript", files: { "packages/harness/src/planted.spec.ts": "export const planted = true;\n" }, message: "Repository unit tests are forbidden (scenario/e2e tests only)" },
  ],
  "no-secrets.mjs": [
    { name: "stripe live key", files: { "apps/desktop/src/secret.rs": 'const KEY: &str = "' + ["sk", "live", "a".repeat(24)].join("_") + '";\n' }, message: "secret-like files/strings" },
    { name: "private key", files: { "README.md": "-----BEGIN " + "PRIVATE KEY-----\n" }, message: "secret-like files/strings" },
    { name: "dotenv file", files: { ".env": "" }, message: "secret-like files/strings" },
  ],
  "one-rune-rev.mjs": [
    { name: "wrong rev", files: { "Cargo.toml": '[workspace.dependencies]\nrune = { git = "https://github.com/anomalyco/rune", rev = "' + "0".repeat(40) + '" }\n' }, message: "expected one Rune rev" },
    { name: "two revs", files: { "Cargo.toml": '[workspace.dependencies]\nrune = { git = "https://github.com/anomalyco/rune", rev = "' + RUNE_REV + '" }\nextra = { git = "https://github.com/anomalyco/rune", rev = "' + "1".repeat(40) + '" }\n' }, message: "expected one Rune rev" },
  ],
  "sidecar-isolation.mjs": [
    { name: "harness process import", files: { "packages/harness/src/index.ts": 'import { spawn } from "node:child_process";\nexport const ok = spawn;\n' }, message: "index.ts imports network/process builtin" },
    { name: "harness fetch", files: { "packages/harness/src/index.ts": 'export async function go() { return await fetch("https://example.com"); }\n' }, message: "index.ts calls network API" },
    { name: "harness vendor dependency", files: { "packages/harness/package.json": '{"name":"harness","dependencies":{"axios":"1"}}\n' }, message: "vendor/network dependency axios" },
    { name: "desktop default test-tooling", files: { "apps/desktop/Cargo.toml": '[features]\ndefault = ["rune-ui", "test-tooling"]\n' }, message: "default desktop feature enables test-tooling" },
  ],
};

function writeTree(dir, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(dir, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function runGuardrail(script, cwd) {
  const scriptPath = join(root, "scripts/guardrails", script);
  return spawnSync(process.execPath, [scriptPath], { cwd, encoding: "utf8", timeout: 30_000 });
}

function checkGuardrails() {
  const scriptsDir = join(root, "scripts/guardrails");
  const scripts = readdirSync(scriptsDir)
    .filter((name) => name.endsWith(".mjs") && name !== "run.mjs" && name !== "fence-canary.mjs")
    .sort();
  for (const script of scripts) {
    if (!guardrailPlants[script]?.length) fail(script + " has no canary plant");
  }
  for (const script of Object.keys(guardrailPlants)) {
    if (!scripts.includes(script)) fail("stale canary plant for missing guardrail " + script);
  }
  const parent = mkdtempSync(join(root, "target", "fence-canary-guardrails-"));
  const base = join(parent, "clean");
  mkdirSync(base);
  try {
    writeTree(base, cleanFiles);
    for (const script of scripts) {
      const clean = runGuardrail(script, base);
      const output = (clean.stderr || "") + (clean.stdout || "");
      if (clean.status !== 0) fail(script + " rejected the clean control: " + output.trim());
      for (const plant of guardrailPlants[script]) {
        const fixture = join(parent, "plant-" + script.replace(/[^a-z0-9]+/gi, "-") + "-" + plant.name.replace(/[^a-z0-9]+/gi, "-"));
        cpSync(base, fixture, { recursive: true });
        writeTree(fixture, plant.files);
        const result = runGuardrail(script, fixture);
        const text = (result.stderr || "") + (result.stdout || "");
        if (result.status === 0) fail(script + " missed plant " + plant.name);
        if (!text.includes(plant.message)) fail(script + " plant " + plant.name + " failed with the wrong diagnostic: " + text.trim());
      }
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

function parseSections(text) {
  const sections = new Map();
  let current = null;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    const header = trimmed.match(/^\[([^\]]+)\]$/);
    if (header) {
      current = header[1];
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    if (current) sections.get(current).push(trimmed);
  }
  return sections;
}

function parseLintLines(lines, section) {
  const out = [];
  for (const line of lines || []) {
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z0-9_-]+)\s*=\s*"([^"]+)"$/);
    if (!match) fail("cannot parse lint line in " + section + ": " + line);
    out.push({ name: match[1], value: match[2], raw: line });
  }
  return out;
}

const lintPlants = {
  "rust:unsafe_code": {
    file: "unsafe_code.rs",
    source: '#![allow(unused_unsafe)]\nfn main() {\n    // SAFETY: canary plant for unsafe_code.\n    let pointer: *const u8 = unsafe { std::ptr::null() };\n    let _ = pointer;\n}\n',
  },
  "clippy:undocumented_unsafe_blocks": {
    file: "undocumented_unsafe_blocks.rs",
    source: '#![allow(unsafe_code, unused_unsafe)]\nfn main() {\n    let pointer: *const u8 = unsafe { std::ptr::null() };\n    let _ = pointer;\n}\n',
  },
  "clippy:unwrap_used": {
    file: "unwrap_used.rs",
    source: "fn value() -> Option<usize> {\n    None\n}\nfn main() {\n    let _ = value().unwrap();\n}\n",
  },
  "clippy:panic": {
    file: "panic.rs",
    source: 'fn main() {\n    let _ = std::env::args().len();\n    panic!("canary plant");\n}\n',
  },
  "clippy:todo": {
    file: "todo.rs",
    source: "fn main() {\n    todo!();\n}\n",
  },
  "clippy:unimplemented": {
    file: "unimplemented.rs",
    source: "fn main() {\n    unimplemented!();\n}\n",
  },
  "clippy:dbg_macro": {
    file: "dbg_macro.rs",
    source: "fn main() {\n    let value = dbg!(std::env::args().len());\n    let _ = value;\n}\n",
  },
};

const typePlants = {
  "std::process::Command": 'fn main() {\n    let command = std::process::Command::new("true");\n    let _ = command;\n}\n',
  "tokio::process::Command": 'fn main() {\n    let command = tokio::process::Command::new("true");\n    let _ = command;\n}\n',
  "rusqlite::Connection": "fn main() {\n    let connection: Option<rusqlite::Connection> = None;\n    let _ = connection;\n}\n",
  "reqwest::Client": "fn main() {\n    let client: Option<reqwest::Client> = None;\n    let _ = client;\n}\n",
  "std::net::TcpListener": "fn main() {\n    let listener: Option<std::net::TcpListener> = None;\n    let _ = listener;\n}\n",
  "tokio::net::TcpListener": "fn main() {\n    let listener: Option<tokio::net::TcpListener> = None;\n    let _ = listener;\n}\n",
  "std::net::TcpStream": "fn main() {\n    let stream: Option<std::net::TcpStream> = None;\n    let _ = stream;\n}\n",
  "tokio::net::TcpStream": "fn main() {\n    let stream: Option<tokio::net::TcpStream> = None;\n    let _ = stream;\n}\n",
};

function ruleOf(diagnostic) {
  const code = diagnostic.code?.code;
  if (typeof code === "string") {
    if (code.startsWith("clippy::")) return "clippy:" + code.slice("clippy::".length);
    return "rust:" + code;
  }
  if (diagnostic.message.includes("usage of an \`unsafe\` block")) return "rust:unsafe_code";
  if (diagnostic.message.includes("unused \`unsafe\` block")) return "rust:unused_unsafe";
  return "rust:" + diagnostic.message;
}

function checkRustFence() {
  const rootCargo = readFileSync(join(root, "Cargo.toml"), "utf8");
  const sections = parseSections(rootCargo);
  const rustLints = parseLintLines(sections.get("workspace.lints.rust"), "workspace.lints.rust");
  const clippyLints = parseLintLines(sections.get("workspace.lints.clippy"), "workspace.lints.clippy");
  if (!rustLints.length || !clippyLints.length) fail("workspace lints are missing from Cargo.toml");
  const active = new Set();
  for (const lint of rustLints) {
    if (lint.value !== "deny" && lint.value !== "forbid") fail("rust lint " + lint.name + " is " + lint.value + ", expected deny");
    active.add("rust:" + lint.name);
  }
  for (const lint of clippyLints) {
    if (lint.value !== "deny" && lint.value !== "forbid") fail("clippy lint " + lint.name + " is " + lint.value + ", expected deny");
    if (lint.name !== "disallowed_types") active.add("clippy:" + lint.name);
  }
  if (!clippyLints.some((lint) => lint.name === "disallowed_types")) fail("clippy::disallowed_types is not enabled in workspace lints");
  for (const key of active) {
    if (!lintPlants[key]) fail("workspace lint " + key + " has no canary plant");
  }
  for (const key of Object.keys(lintPlants)) {
    if (!active.has(key)) fail("stale canary plant " + key + " has no workspace lint");
  }

  const clippyToml = readFileSync(join(root, "clippy.toml"), "utf8");
  const block = clippyToml.match(/disallowed-types\s*=\s*\[([\s\S]*?)\]/);
  if (!block) fail("clippy.toml has no disallowed-types list");
  const disallowed = [...block[1].matchAll(/path\s*=\s*"([^"]+)"/g)].map((match) => match[1]).sort();
  if (!disallowed.length) fail("clippy.toml disallowed-types is empty");
  for (const path of disallowed) {
    if (!typePlants[path]) fail("disallowed type " + path + " has no canary plant");
  }
  for (const path of Object.keys(typePlants)) {
    if (!disallowed.includes(path)) fail("stale canary plant for disallowed type " + path);
  }

  const workspace = parseSections(rootCargo).get("workspace");
  if (!workspace) fail("Cargo.toml has no workspace section");
  const membersMatch = rootCargo.match(/\[workspace\][\s\S]*?members\s*=\s*\[([\s\S]*?)\]/);
  if (!membersMatch) fail("Cargo.toml has no workspace members");
  for (const member of [...membersMatch[1].matchAll(/"([^"]+)"/g)].map((match) => match[1])) {
    const manifest = readFileSync(join(root, member, "Cargo.toml"), "utf8");
    const lints = parseSections(manifest).get("lints");
    if (!lints || lints.filter(Boolean).join("|") !== "workspace = true") fail(member + "/Cargo.toml does not inherit workspace lints");
  }

  const dir = mkdtempSync(join(root, "target", "fence-canary-"));
  try {
    const crateDir = join(dir, "crate");
    mkdirSync(join(crateDir, "src", "bin"), { recursive: true });
    mkdirSync(join(dir, "stubs", "tokio", "src"), { recursive: true });
    mkdirSync(join(dir, "stubs", "rusqlite", "src"), { recursive: true });
    mkdirSync(join(dir, "stubs", "reqwest", "src"), { recursive: true });
    writeFileSync(join(dir, "clippy.toml"), clippyToml);
    writeFileSync(join(dir, "Cargo.toml"), [
      "[workspace]",
      'members = ["crate", "stubs/tokio", "stubs/rusqlite", "stubs/reqwest"]',
      'resolver = "3"',
      "",
      "[workspace.lints.rust]",
      ...rustLints.map((lint) => lint.raw),
      "",
      "[workspace.lints.clippy]",
      ...clippyLints.map((lint) => lint.raw),
      "",
    ].join("\n"));
    writeFileSync(join(crateDir, "Cargo.toml"), [
      "[package]",
      'name = "fence-canary-crate"',
      'version = "0.1.0"',
      'edition = "2024"',
      "",
      "[dependencies]",
      'tokio = { path = "../stubs/tokio" }',
      'rusqlite = { path = "../stubs/rusqlite" }',
      'reqwest = { path = "../stubs/reqwest" }',
      "",
      "[lints]",
      "workspace = true",
      "",
    ].join("\n"));
    writeFileSync(join(dir, "stubs/tokio/Cargo.toml"), '[package]\nname = "tokio"\nversion = "0.1.0"\nedition = "2024"\n');
    writeFileSync(join(dir, "stubs/tokio/src/lib.rs"), '#![allow(dead_code, clippy::disallowed_types)]\npub mod process {\n    pub struct Command;\n    impl Command {\n        pub fn new(_: &str) -> Self {\n            Command\n        }\n    }\n}\npub mod net {\n    pub struct TcpListener;\n    pub struct TcpStream;\n}\n');
    writeFileSync(join(dir, "stubs/rusqlite/Cargo.toml"), '[package]\nname = "rusqlite"\nversion = "0.1.0"\nedition = "2024"\n');
    writeFileSync(join(dir, "stubs/rusqlite/src/lib.rs"), "#![allow(dead_code, clippy::disallowed_types)]\npub struct Connection;\n");
    writeFileSync(join(dir, "stubs/reqwest/Cargo.toml"), '[package]\nname = "reqwest"\nversion = "0.1.0"\nedition = "2024"\n');
    writeFileSync(join(dir, "stubs/reqwest/src/lib.rs"), "#![allow(dead_code, clippy::disallowed_types)]\npub struct Client;\n");

    const cleanSource = "pub fn clean(value: Option<usize>) -> usize {\n    value.unwrap_or(7)\n}\n";
    writeFileSync(join(crateDir, "src/lib.rs"), cleanSource);
    const expected = new Map();
    expected.set("lib.rs", []);
    for (const [key, plant] of Object.entries(lintPlants)) {
      writeFileSync(join(crateDir, "src/bin", plant.file), plant.source);
      expected.set(plant.file, ["error:" + key]);
    }
    for (const [typePath, source] of Object.entries(typePlants)) {
      const file = "type_" + typePath.toLowerCase().replace(/[^a-z0-9]+/g, "_") + ".rs";
      writeFileSync(join(crateDir, "src/bin", file), source);
      expected.set(file, ["error:clippy:disallowed_types"]);
    }

    const runClippy = (args) => {
      const result = spawnSync("cargo", ["clippy", ...args, "--message-format=json"], {
        cwd: crateDir,
        env: { ...process.env, CARGO_TARGET_DIR: join(dir, "target") },
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (result.error) fail("cargo clippy could not run: " + result.error.message);
      const found = new Map();
      for (const line of (result.stdout || "").split("\n")) {
        if (!line.trim().startsWith("{")) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.reason !== "compiler-message") continue;
        const diagnostic = message.message;
        if (diagnostic.level !== "error" && diagnostic.level !== "warning") continue;
        const span = diagnostic.spans?.find((candidate) => candidate.is_primary) ?? diagnostic.spans?.[0];
        if (!span?.file_name) continue;
        const file = basename(span.file_name);
        const key = diagnostic.level + ":" + ruleOf(diagnostic);
        if (!found.has(file)) found.set(file, new Set());
        found.get(file).add(key);
      }
      return { status: result.status, found };
    };
    const clean = runClippy(["--lib"]);
    if (clean.status !== 0) fail("clean canary control failed to lint");
    if (clean.found.size) fail("clean canary control produced diagnostics: " + [...clean.found].map(([file, keys]) => file + ":" + [...keys].join(",")).join(" "));
    for (const [file, keys] of expected) {
      if (file === "lib.rs") continue;
      const target = file.slice(0, -3);
      const result = runClippy(["--bin", target]);
      if (result.status === 0) fail("plant " + file + " was not caught by cargo clippy");
      const actual = [...(result.found.get(file) ?? [])].sort();
      const wanted = [...keys].sort();
      if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
        fail("plant " + file + " produced " + (actual.join(", ") || "no diagnostics") + ", expected " + (wanted.join(", ") || "none"));
      }
      for (const other of result.found.keys()) {
        if (other !== file) fail("unexpected canary diagnostic in " + other + " for " + file);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

mkdirSync(join(root, "target"), { recursive: true });
checkGuardrails();
checkRustFence();
console.log("fence-canary: ok");

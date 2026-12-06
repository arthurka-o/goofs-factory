import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import { REPO_ROOT } from "./contract-harness";

/**
 * The rule this codebase exists to hold. It is checked mechanically because it was
 * violated silently last time: `packages/types` shipped an `OverlayState` whose fields
 * were one goof's, and every test still passed.
 *
 * This is a heuristic and it knows it — the real guard is the two goofs above running on
 * unmodified shared code. But a word list catches the specific way it went wrong before,
 * and costs nothing.
 *
 * Concepts belonging to exactly one goof. Deliberately excludes generic vocabulary the
 * platform legitimately owns — `cell`, `grid`, and `board` are control primitives that any
 * board-shaped goof uses, not bingo's private property.
 */
const GOOF_CONCEPTS = [
  "spotlight",
  "bingo",
  "soundboard",
  "curtain",
  "reroll",
  "fanfare",
  "selectedviewer",
  "viewerimage",
  "clearboard",
  "def-spotlight",
  "def-bingo",
  "def-soundboard",
  "def-curtain",
];

/**
 * The same rule, one axis over. A TTS vendor's vocabulary in the goof contract is the same
 * category of mistake as one goof's vocabulary in the platform types: it typechecks, works
 * fine, and quietly makes the thing unswappable. `packages/tts` is where vendor names are
 * allowed to exist, and nowhere else.
 */
const VENDOR_NAMES = ["elevenlabs", "xi-api-key", "azure", "ocp-apim", "eleven_flash"];

/**
 * The same rule for the other vendor axis.
 *
 * A shared package that names an inference vendor is the same mistake: the vendor's vocabulary
 * reaches into the platform, and the platform stops being able to swap it. `@goofs/llm` is where
 * a vendor name may exist, and the packages above it reach it through a capability.
 */
const LLM_VENDOR_NAMES = ["openai", "anthropic", "deepseek", "minimax", "claude", "gpt-"];

const SHARED_PACKAGES = [
  "packages/types/src",
  "packages/goof-sdk/src",
  "packages/platform-primitives/src",
];

const CONTRACT_SURFACES = [
  "packages/goof-sdk/src",
  "goofs/spotlight",
  "goofs/bingo",
  "goofs/soundboard",
  "goofs/curtain",
];

async function sourceFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    if (!/\.tsx?$/.test(entry.name)) continue;
    out.push(join(entry.parentPath, entry.name));
  }
  return out;
}

/**
 * The rule is about code, not prose. Explaining *why* the boundary exists — including by
 * naming the goofs that stress it — is exactly what these comments are for, so they are
 * stripped before the scan rather than being forced into euphemism.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

describe("M2 (a) — no goof-specific code in any shared package", () => {
  test("shared packages name no concept from one specific goof", async () => {
    const offences: string[] = [];

    for (const pkg of SHARED_PACKAGES) {
      const root = join(REPO_ROOT, pkg);
      for (const file of await sourceFiles(root)) {
        const code = stripComments(await readFile(file, "utf8")).toLowerCase();
        for (const concept of GOOF_CONCEPTS) {
          if (code.includes(concept)) {
            offences.push(`${file.replace(REPO_ROOT + "/", "")}: "${concept}"`);
          }
        }
      }
    }

    assert.deepEqual(
      offences,
      [],
      `Shared packages must not name a specific goof's concepts:\n${offences.join("\n")}`
    );
  });

  test("the goof contract and shipped goofs name no TTS vendor", async () => {
    const offences: string[] = [];

    for (const surface of CONTRACT_SURFACES) {
      const root = join(REPO_ROOT, surface);
      for (const file of await sourceFiles(root)) {
        const code = stripComments(await readFile(file, "utf8")).toLowerCase();
        for (const vendor of VENDOR_NAMES) {
          if (code.includes(vendor)) {
            offences.push(`${file.replace(REPO_ROOT + "/", "")}: "${vendor}"`);
          }
        }
      }
    }

    assert.deepEqual(
      offences,
      [],
      `Only packages/tts may name a TTS vendor:\n${offences.join("\n")}`
    );
  });

  test("no shared package names an inference vendor", async () => {
    const offences: string[] = [];

    for (const pkg of SHARED_PACKAGES) {
      const root = join(REPO_ROOT, pkg);
      for (const file of await sourceFiles(root)) {
        const code = stripComments(await readFile(file, "utf8")).toLowerCase();
        for (const vendor of LLM_VENDOR_NAMES) {
          if (code.includes(vendor)) {
            offences.push(`${file.replace(REPO_ROOT + "/", "")}: "${vendor}"`);
          }
        }
      }
    }

    assert.deepEqual(
      offences,
      [],
      `Only packages/llm may name an inference vendor:\n${offences.join("\n")}`
    );
  });
});

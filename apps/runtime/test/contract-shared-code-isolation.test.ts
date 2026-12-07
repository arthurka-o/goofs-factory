import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import { REPO_ROOT } from "./contract-harness";

/** List only concepts owned by exactly one goof; generic platform vocabulary (cell, grid, board) is deliberately excluded. */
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

/** Vendor names may appear only in `packages/tts`; elsewhere they typecheck but make the module unswappable. */
const VENDOR_NAMES = ["elevenlabs", "xi-api-key", "azure", "ocp-apim", "eleven_flash"];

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

/** Only code is scanned: comments are stripped first, so explanatory comments may name goofs. */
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
});

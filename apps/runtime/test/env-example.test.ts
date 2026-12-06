import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import { REPO_ROOT } from "./contract-harness";

/**
 * `.env.example` is the only description of the knobs this system has, and it is prose, so it
 * rots. Two ways: a variable the code reads and the file never mentions, and a provider name
 * the file offers that the code no longer accepts — the second is how a streamer ends up with a
 * configuration that fails at boot with a message about an option they thought they were told
 * about.
 *
 * Both are checked against the code, which is the only thing that does not drift.
 */

async function sourceFiles(): Promise<string[]> {
  const out: string[] = [];
  const walk = async (path: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (["node_modules", "dist", ".next", "drizzle", "test", "fixtures", "prompts"].includes(entry.name)) continue;
      const next = join(path, entry.name);
      if (entry.isDirectory()) await walk(next);
      else if (/\.(ts|tsx|mts|cts)$/.test(entry.name)) out.push(next);
    }
  };
  for (const dir of [
    "apps/runtime/src",
    "apps/runtime/scripts",
    "apps/web/src",
    "packages",
    "e2e/src",
  ]) {
    await walk(join(REPO_ROOT, dir));
  }
  out.push(join(REPO_ROOT, "apps/web/next.config.ts"));
  return out;
}

async function allSourceText(): Promise<string> {
  const parts: string[] = [];
  for (const file of await sourceFiles()) {
    parts.push(await readFile(file, "utf8"));
  }
  return parts.join("\n");
}

/** The variables the code reads out of the environment. */
function variablesRead(text: string): Set<string> {
  const read = new Set<string>();
  for (const match of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) read.add(match[1]);
  for (const match of text.matchAll(/process\.env\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g)) read.add(match[1]);
  // The two env surfaces read through a helper rather than `process.env` directly.
  for (const match of text.matchAll(/\b(?:required|env|readEnv|envVar)\(\s*["']([A-Z][A-Z0-9_]*)["']/g)) read.add(match[1]);
  return read;
}

/** The variables `.env.example` lists, commented-out ones included: those are knobs too. */
function variablesDocumented(example: string): Set<string> {
  const documented = new Set<string>();
  for (const match of example.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)) documented.add(match[1]);
  return documented;
}

/**
 * Variables the platform sets rather than this code.
 *
 * `NODE_ENV` is Next.js's, and `NEXT_DIST_DIR` is its build output directory. Listing them in
 * `.env.example` would invite someone to set them.
 */
const PLATFORM_VARIABLES = new Set(["NODE_ENV", "NEXT_DIST_DIR"]);

describe(".env.example describes the knobs there are", () => {
  test("every variable the code reads is listed", async () => {
    const text = await allSourceText();
    const documented = variablesDocumented(await readFile(join(REPO_ROOT, ".env.example"), "utf8"));

    const missing = [...variablesRead(text)]
      .filter((name) => !PLATFORM_VARIABLES.has(name))
      .filter((name) => !documented.has(name))
      .sort();

    assert.deepEqual(missing, [], `These are read but not in .env.example: ${missing.join(", ")}`);
  });

  test("every variable listed is read", async () => {
    const text = await allSourceText();
    const documented = variablesDocumented(await readFile(join(REPO_ROOT, ".env.example"), "utf8"));

    const unread = [...documented]
      .filter((name) => !variablesRead(text).has(name))
      // A name that appears in the source at all counts: a knob can be read by a name the
      // pattern above does not catch.
      .filter((name) => !text.includes(name))
      .sort();

    assert.deepEqual(unread, [], `These are in .env.example but nothing reads them: ${unread.join(", ")}`);
  });

  test("the provider names offered are the providers the code accepts", async () => {
    const example = await readFile(join(REPO_ROOT, ".env.example"), "utf8");

    const tts = await readFile(join(REPO_ROOT, "packages/tts/src/index.ts"), "utf8");
    const ttsNames = tts.match(/export type TtsProviderName =([^;]+);/)?.[1] ?? "";
    const ttsList = [...ttsNames.matchAll(/"([a-z]+)"/g)].map((match) => match[1]);
    assert.ok(ttsList.length > 0, "the TTS provider list was found in the code");

    const llm = await readFile(join(REPO_ROOT, "packages/llm/src/index.ts"), "utf8");
    const llmNames = llm.match(/const NAMES = \[([^\]]+)\]/)?.[1] ?? "";
    const llmList = [...llmNames.matchAll(/"([a-z]+)"/g)].map((match) => match[1]);
    assert.ok(llmList.length > 0, "the LLM provider list was found in the code");

    // The file lists them the same way the code names them, so one string proves both
    // directions: a name the code dropped is not offered, and a name the code added is.
    // The file wraps its lines and comments them, so the comparison is over the text with the
    // comment markers removed and runs of whitespace collapsed to one space.
    const flat = example
      .replace(/^\s*#\s?/gm, "")
      .replace(/\s+/g, " ");
    assert.ok(
      flat.includes(ttsList.join(" | ")),
      `.env.example should offer TTS_PROVIDER as: ${ttsList.join(" | ")}`
    );
    assert.ok(
      flat.includes(llmList.join(" | ")),
      `.env.example should offer LLM_PROVIDER as: ${llmList.join(" | ")}`
    );
  });
});

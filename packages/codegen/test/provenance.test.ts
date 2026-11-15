import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import {
  CONTRACT_PACKAGES,
  PROVENANCE_MARKERS,
  contractSurface,
  stripMarkers,
  testingSurface,
} from "../src/surface";

/**
 * The repo root, derived from this file rather than imported: `@goofs/codegen`'s tests have no
 * harness module, and adding one for a single constant would be the larger change.
 */
const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..", "..", "..");


/**
 * Provenance markers: `memory/provenance-markers.md` holds the rule, this holds it to it.
 *
 * One rule, checked because it is cheap to break and expensive to notice. A marker is review
 * apparatus for Arthur. `@goofs/goof-sdk`'s doc comments are compiled into the generation
 * prompt by `surface.ts`, so a marker left in there does two bad things at once: it costs
 * tokens on every round, and it puts `decided:` — meaning "Arthur approved this" — into
 * generated bundles, which are stream overlays.
 *
 * The vocabulary is allowed to exist in those comments. The prompt just must not carry it.
 */

const MARKERS = PROVENANCE_MARKERS as readonly string[];

describe("provenance markers", () => {
  test("the vocabulary is the four classes, and each is a label not a word of prose", () => {
    assert.deepEqual(
      [...MARKERS].sort(),
      ["decided:", "inferred:", "measured:", "observed:"],
      "Adding a marker means teaching `pnpm provenance` and `stripMarkers` about it. " +
        "If the new class needs different handling, this is the place that says so."
    );
    for (const marker of MARKERS) {
      assert.ok(marker.endsWith(":"), `${marker} should end in a colon — it leads a line`);
    }
  });

  test("strips a marker from the start of a doc-comment line", () => {
    const cases: Array<[string, string]> = [
      ["   * inferred: the thing\n", "   * the thing\n"],
      ["  // measured: a claim\n", "  // a claim\n"],
      ["* decided: a ruling\n", "* a ruling\n"],
      ["/** observed: an anecdote */", "/** an anecdote */"],
    ];
    for (const [input, want] of cases) {
      assert.equal(stripMarkers(input), want, `stripMarkers(${JSON.stringify(input)})`);
    }
  });

  test("strips several markers, and every class, in one pass", () => {
    const input =
      " * inferred: one.\n * Measured against two.\n" +
      " * observed: three.\n * decided: four.\n" +
      " * measured: five.\n";
    const out = stripMarkers(input);
    for (const marker of MARKERS) {
      assert.ok(!out.includes(marker), `${marker} survived: ${JSON.stringify(out)}`);
    }
    assert.equal(out.match(/^\s*\*\s*\w/gm)?.length, 5, "one sentence per marked line survives");
  });

  test("strips a marker mid-comment but keeps the sentence it leads", () => {
    assert.equal(
      stripMarkers(" * The result is real. inferred: and here is why.\n"),
      " * The result is real. inferred: and here is why.\n",
      "a marker that does not lead its own line is the word `inferred`, not a label — " +
        "and rewriting it would change prose the author wrote"
    );
  });

  test("leaves code alone", () => {
    // A string literal that happens to contain a marker is not a comment, and a model
    // comparing declarations needs it verbatim.
    const input = 'declare const x: "inferred:" | "measured:";\n';
    assert.equal(stripMarkers(input), input);
  });

  test("the contract surface ships no marker to a goof author", () => {
    // The real assertion, on the real text. `contract-m2a-isolation.test.ts` already
    // establishes the shape: the rule is about what reaches the model.
    const surface = contractSurface();
    assert.ok(surface.length > 1000, "surface should be non-empty, or this test is vacuous");
    for (const marker of MARKERS) {
      const hit = surface.indexOf(marker);
      assert.equal(
        hit,
        -1,
        `the generation prompt carries "${marker}" at offset ${hit}. Markers are ` +
          `review apparatus and must not be shipped — see memory/provenance-markers.md`
      );
    }
  });

  test("the testing surface ships no marker either", () => {
    for (const marker of MARKERS) {
      assert.ok(
        !testingSurface().includes(marker),
        `testingSurface() carries "${marker}" — it reaches the tests prompt the same way`
      );
    }
  });

  test("stripping is idempotent, because `surface.ts` caches the stripped text", () => {
    const once = stripMarkers(" * inferred: a claim\n");
    assert.equal(stripMarkers(once), once);
  });

  test("the SDK's own comments use the vocabulary, so this is not a rule with no users", async () => {
    // Guards the opposite failure: if nobody marked anything, the strip would be untested
    // against real input and the whole thing would be a rule waiting to be ignored.
    let marked = 0;
    for (const pkg of CONTRACT_PACKAGES) {
      const src = join(REPO_ROOT, pkg.replace("@goofs/", "packages/"), "src");
      await countMarkers(src, (n) => (marked += n));
    }
    assert.ok(
      marked > 0,
      "no provenance markers anywhere in @goofs/goof-sdk or @goofs/overlay-primitives — " +
        "either the vocabulary went unused or it was written in files the prompt does not ship"
    );
  });
});

/**
 * How many marked lines are in a directory tree. Comments only — the count is about whether
 * the vocabulary reaches the shipped surface, not about auditing anyone's claims.
 */
async function countMarkers(dir: string, add: (n: number) => void): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true, recursive: true });
  } catch {
    return;
  }
  const pattern = new RegExp(
    `^[ \\t]*(?:\\*+|//)[ \\t]*(?:${MARKERS.join("|")})`,
    "gm"
  );
  for (const entry of entries) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
    const text = await readFile(join(entry.parentPath, entry.name), "utf8");
    add(text.match(pattern)?.length ?? 0);
  }
}
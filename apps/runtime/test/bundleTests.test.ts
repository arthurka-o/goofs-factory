import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { GOOFS_DIR } from "./harness";
import { runBundleTests } from "../src/goof/testRunner";

/**
 * The generated-test path, proven against the two hand-written bundles.
 *
 * Both, and for the same reason every other contract check is written against both: a runner
 * that worked for one goof would be indistinguishable from one hardcoded to it. Bingo drives
 * everything through controls and uses no capabilities; spotlight drives through chat, the
 * pool and TTS. Between them the driver's whole surface is exercised.
 *
 * The last test here is the one that matters most. A runner that reported every bundle as
 * passing would look exactly like a working one from the other two.
 */

async function readBundle(slug: string): Promise<GoofBundleFiles> {
  const dir = join(GOOFS_DIR, slug);
  const files: GoofBundleFiles = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile()) files[entry.name] = await readFile(join(dir, entry.name), "utf8");
  }
  return files;
}

describe("a bundle's own tests", () => {
  for (const slug of ["spotlight", "bingo"]) {
    test(`${slug} passes its own logic.test.ts`, async () => {
      const problems = await runBundleTests(await readBundle(slug));
      assert.deepEqual(problems, [], problems.map((p) => p.message).join("\n"));
    });
  }

  test("a bundle with no tests is not a failing bundle", async () => {
    const files = await readBundle("bingo");
    delete files["logic.test.ts"];

    assert.deepEqual(await runBundleTests(files), []);
  });

  test("a goof that stops doing its job fails its own tests", async () => {
    const files = await readBundle("bingo");
    // Marking a square becomes a no-op. It still typechecks, still lints, still compiles, and
    // still renders a board — which is exactly the class of defect generation produces and
    // static validation cannot see.
    files["logic.ts"] = files["logic.ts"].replace(
      "void goof.state.publish({ marked: next.marked, lines: next.lines });",
      "void goof.state.publish({ lines: next.lines });"
    );

    const problems = await runBundleTests(files);
    assert.ok(problems.length > 0, "a board that cannot be marked must fail");
    assert.ok(
      problems.every((problem) => problem.file === "logic.test.ts"),
      "failures are attributed to the test file the repair round will read"
    );
    assert.match(problems[0].message, /marked and unmarked/);
  });
});

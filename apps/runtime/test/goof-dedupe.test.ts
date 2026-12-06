import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { GoofTestCase, PlatformId } from "@goofs/goof-sdk";
import { countBeats, usesBeatPacing } from "../src/goof/beats";
import { readAllBundleFiles, readBundleFiles } from "../src/goof/bundle-files";

/**
 * The two duplications this file guards, both of which failed *quietly* when they drifted.
 *
 * The beat scan is asked two different questions by two different callers — the panel counts
 * a case's beats, the take player asks whether there are any — and the bundle reader is
 * asked two different questions by two different callers — the seeder wants a bundle's
 * source, the test harness wants everything the loader will be handed. Both are one
 * implementation now, and these are the tests that say what each answer has to be.
 */

/** The bits of the test handle a case touches. The scan reads the source; it never runs it. */
interface BeatTest {
  beat(label: string): void;
  say(text: string): void;
}

/**
 * A test case's `run`, as the scan sees it — which is the function's own text, so the text
 * is what the test controls.
 */
function asRun(run: (test: BeatTest) => void): GoofTestCase<unknown, PlatformId>["run"] {
  return run as unknown as GoofTestCase<unknown, PlatformId>["run"];
}

describe("the beat scan", () => {
  const twoBeats = asRun((test) => {
    test.beat("one");
    test.say("hello");
    test.beat("two");
  });

  const noBeats = asRun((test) => {
    test.say("hello");
  });

  test("counts the markers a case has", () => {
    assert.equal(countBeats(twoBeats), 2);
    assert.equal(countBeats(noBeats), 0);
  });

  test("a call with a space before its parenthesis is still a beat", () => {
    // The scan is over source text, so the shape of the call is what it can see.
    const spaced = asRun((test) => {
      test.beat ("one");
    });
    assert.equal(countBeats(spaced), 1);
  });

  test("a name that merely starts with `beat` is not a beat", () => {
    const notABeat = asRun((test) => {
      test.say("beatLabel");
    });
    assert.equal(countBeats(notABeat), 0);
  });

  test("the count and the pacing question are the same scan", () => {
    // The panel counts beats and the take player asks whether there are any. If the two ever
    // read different patterns again, a case the panel calls watchable would be paced per
    // action — a take the streamer watches stutter.
    for (const run of [twoBeats, noBeats]) {
      assert.equal(usesBeatPacing(run), countBeats(run) > 0);
    }
  });
});

describe("the bundle readers", () => {
  /** A directory with one of everything a bundle directory can hold. */
  async function bundleDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "goofs-bundle-"));
    await writeFile(join(dir, "logic.ts"), "export const x = 1;");
    await writeFile(join(dir, "view.tsx"), "export const x = 1;");
    await writeFile(join(dir, "README.md"), "not source");
    await mkdir(join(dir, "nested"));
    return dir;
  }

  test("the filtered reader reads a bundle's source and nothing else", async () => {
    const dir = await bundleDir();
    try {
      const files = await readBundleFiles(dir);
      assert.deepEqual(Object.keys(files).sort(), ["logic.ts", "view.tsx"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the unfiltered reader reads everything the loader will be handed", async () => {
    // The harness's reader, deliberately wider: the loader's job is to compile whatever a
    // bundle contains, and a reader that filtered by extension would quietly stop handing it
    // the cases it exists to handle.
    const dir = await bundleDir();
    try {
      const files = await readAllBundleFiles(dir);
      assert.deepEqual(Object.keys(files).sort(), ["README.md", "logic.ts", "view.tsx"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

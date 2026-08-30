import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { readBundle } from "./harness";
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

describe("a bundle's own tests", () => {
  for (const slug of ["spotlight", "bingo", "soundboard"]) {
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

/**
 * What the child process is for.
 *
 * Each of these is a bundle that, run in the runtime's own process, would take the runtime
 * with it — a hang, an exit, a read of the environment the runtime was started with. They are
 * written by replacing bingo's `logic.test.ts` wholesale, because the defect has to live in
 * generated code that the platform agreed to run, which is exactly what a bundle's own tests
 * are.
 *
 * `globalThis.process` rather than `process`: the lint ban is written against the bare
 * identifier, and reaching it through the global object walks straight past it. That is a real
 * gap in a static check and it is the argument for the process boundary underneath — a bundle
 * only has to be caught by one of the two.
 */
function bingoWithTest(source: string): Promise<GoofBundleFiles> {
  return readBundle("bingo").then((files) => ({ ...files, "logic.test.ts": source }));
}

const singleCase = (name: string, body: string) => `
import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const tests: GoofTestCase<State>[] = [
  { name: ${JSON.stringify(name)}, async run(test) { ${body} } },
];

export default tests;
`;

describe("generated code runs where it can be killed", () => {
  test("a test that never returns is a failed round, not a hung runtime", async () => {
    const files = await bingoWithTest(
      singleCase("spins forever", "while (true) {} test.assert(true, 'unreachable');")
    );

    const started = Date.now();
    const problems = await runBundleTests(files, { timeoutMs: 3000 });

    assert.equal(problems.length, 1);
    assert.match(problems[0].message, /did not finish within 3s/);
    // The case that was in flight, which only the child's own progress report can supply.
    assert.match(problems[0].message, /spins forever/);
    assert.ok(Date.now() - started < 12_000, "it was killed rather than waited out");
  });

  test("a bundle cannot read the credentials the runtime was started with", async () => {
    process.env.GOOFS_TEST_FAKE_SECRET = "must-not-be-readable";
    try {
      const files = await bingoWithTest(
        singleCase(
          "reads the environment",
          "test.assertEqual(globalThis.process.env.GOOFS_TEST_FAKE_SECRET, undefined, 'leaked');"
        )
      );

      assert.deepEqual(await runBundleTests(files), []);
    } finally {
      delete process.env.GOOFS_TEST_FAKE_SECRET;
    }
  });

  test("a bundle that kills its own process is reported, not silently passed", async () => {
    const files = await bingoWithTest(
      singleCase("exits", "globalThis.process.exit(0); test.assert(true, 'unreachable');")
    );

    const problems = await runBundleTests(files);

    assert.equal(problems.length, 1);
    assert.match(problems[0].message, /stopped without a result/);
    assert.equal(problems[0].file, "logic.test.ts");
  });
});

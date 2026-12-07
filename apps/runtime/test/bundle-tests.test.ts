import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { readBundle } from "./harness";
import { runBundleTests } from "../src/generation/test-runner";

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
    // Dropping `marked` from the publish is silent: it typechecks, lints, compiles, and still renders a board.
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

  /**
   * The declaration is what a streamer reads before a goof goes live, so the run that decides
   * whether to keep a bundle has to see the same warnings the live instance would raise.
   */
  test("a bundle's own test run raises the capability warning its declaration earns", async () => {
    const files = await readBundle("spotlight");
    files["capabilities.ts"] =
      'import type { GoofCapabilityManifest } from "@goofs/goof-sdk";\n' +
      "export const capabilities: GoofCapabilityManifest = [];\n";
    files["logic.test.ts"] = singleCase(
      "reads chat it never declared",
      `test.assert(test.logs().some((entry) => entry.message.includes("without declaring")), "an undeclared capability must warn in the bundle's own run");`
    );

    assert.deepEqual(await runBundleTests(files), []);
  });
});

const TIMED_FADE =
  "    void goof.state.publish({ marked: next.marked, lines: next.lines });\n    republish(next);";
const FADING_FADE =
  "    void goof.state.publish({ marked: next.marked, lines: next.lines });\n" +
  "    republish(next);\n" +
  "    // The mark fades on its own after five seconds.\n" +
  "    setTimeout(() => {\n" +
  "      const current = goof.state.get();\n" +
  "      const faded: State = { ...current, marked: [], lines: [] };\n" +
  "      void goof.state.publish({ marked: faded.marked, lines: faded.lines });\n" +
  "      republish(faded);\n" +
  "    }, 5_000);";

function bingoWithFadingMark(source: string): Promise<GoofBundleFiles> {
  return bingoWithTest(source).then((files) => {
    const patched = files["logic.ts"].replace(TIMED_FADE, FADING_FADE);
    assert.notEqual(patched, files["logic.ts"], "the anchor for the fading mark is still there");
    files["logic.ts"] = patched;
    return files;
  });
}

describe("a goof whose behaviour is a delay", () => {
  // `board:<index>` is how a grid press reaches the board — `CELL_PREFIX` plus the cell index,
  // which is what the existing bingo cases use.
  const MARK = `await test.press("board:0", "0");`;

  test("the delay is assertable, and lands on the deadline the goof chose", async () => {
    const files = await bingoWithFadingMark(
      singleCase(
        "the mark is gone five seconds after it went on",
        `
        ${MARK}
        test.assert(test.state().marked.length === 1, "marked at once");
        await test.advance(4_999);
        test.assert(test.state().marked.length === 1, "still marked just before the deadline");
        await test.advance(1);
        test.assert(test.state().marked.length === 0, "gone on the fifth second");
        `
      )
    );

    assert.deepEqual(await runBundleTests(files), []);
  });

  /** A timer that has not been advanced to has not fired. */
  test("a timer the case never advances to does not fire", async () => {
    const files = await bingoWithFadingMark(
      singleCase(
        "asserted without waiting",
        `
        ${MARK}
        test.assert(test.state().marked.length === 0, "gone immediately, which is not a delay");
        `
      )
    );

    const problems = await runBundleTests(files);
    assert.equal(problems.length, 1);
    assert.match(problems[0].message, /gone immediately/);
  });

  /** The boundary is the goof's, not the harness's: 4s of a 5s hold is still held. */
  test("advancing less than the deadline leaves the state alone", async () => {
    const files = await bingoWithFadingMark(
      singleCase(
        "advanced four seconds",
        `
        ${MARK}
        await test.advance(4_000);
        test.assert(test.state().marked.length === 0, "faded after four seconds, not five");
        `
      )
    );

    const problems = await runBundleTests(files);
    assert.equal(problems.length, 1);
    assert.match(problems[0].message, /faded after four seconds/);
  });

  test("a case never waits out the delay in real time", async () => {
    const files = await bingoWithFadingMark(
      singleCase(
        "advances past a long hold",
        `
        ${MARK}
        // Without this the case would pass on a board that was never marked at all, which is
        // what it did the first time this was written.
        test.assert(test.state().marked.length === 1, "marked before the hour passes");
        await test.advance(60 * 60 * 1000);
        test.assert(test.state().marked.length === 0, "gone after an hour");
        `
      )
    );

    const started = Date.now();
    assert.deepEqual(await runBundleTests(files), []);
    // The child is spawned, the bundle compiled and the case run. A harness that slept for the
    // hour would blow straight past this, and so would the parent's own 15s kill.
    assert.ok(Date.now() - started < 15_000, "an hour of logical time is not an hour of real time");
  });
});

/** The lint ban covers the bare `process` identifier; `globalThis.process` reaches the API past it. */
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

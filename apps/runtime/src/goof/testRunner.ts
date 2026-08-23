import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ValidationProblem } from "@goofs/codegen";
import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import { runGoofTests } from "@goofs/platform-primitives";
import { compileBundle } from "./loader";

/**
 * Compiles a bundle and runs its own `logic.test.ts` against it, reporting failures in the
 * shape the repair loop already speaks.
 *
 * This is the first place the platform executes generated code as part of *deciding whether to
 * keep it*, and it does so in this process, unsandboxed. The lint bans are what make that
 * defensible today — a bundle cannot open a socket, read the disk, or import anything outside
 * the two contract packages — but they say nothing about a goof that simply never returns.
 * There is no timeout here and a generated `while (true)` hangs the pipeline. Accepted
 * deliberately while generation is a CLI a person watches; it is the first thing that has to
 * change when anything else can trigger a generation.
 */
export async function runBundleTests(files: GoofBundleFiles): Promise<ValidationProblem[]> {
  if (typeof files[BUNDLE_TEST] !== "string") return [];

  /**
   * **The `goofs-test-` prefix is load-bearing, and it is paired with `--ignore` in this
   * package's `dev` script.** Compiling here writes a module, importing it puts that module
   * into `tsx watch`'s watched set — it watches the graph it actually loads, wherever that
   * is, not just `src` — and the `rm` below then deletes a watched file. tsx reads the unlink
   * as a change and restarts the runtime.
   *
   * That restart lands at the worst possible moment: tests are the last thing a round does, so
   * the process dies just as the goof is stored and the streamer is redirected to its panel,
   * which then cannot reach the runtime. It cost an afternoon to find, because every visible
   * symptom pointed at the store path and the actual trigger was a temp directory being
   * cleaned up correctly.
   *
   * The pattern in that script is rooted at an absolute `/tmp`, because a relative glob does
   * not match what tsx tests it against — measured, not assumed. If `TMPDIR` is ever not
   * `/tmp`, the ignore stops matching and the restart comes back.
   */
  const cacheRoot = await mkdtemp(join(tmpdir(), "goofs-test-"));
  try {
    const compiled = await compileBundle(files, { cacheRoot });
    if (compiled.tests.length === 0) {
      return [
        {
          file: BUNDLE_TEST,
          line: 0,
          message: `${BUNDLE_TEST} must default-export an array of test cases; it exported none.`,
        },
      ];
    }

    const results = await runGoofTests({
      start: compiled.start,
      initialState: compiled.initialState,
      cases: compiled.tests,
    });

    // The test's own name, not just its assertion message: a repair round that is told "the
    // top row wins — expected [[0,1,2,3,4]], got []" can see both what was being asserted and
    // what happened, and those are different halves of the same sentence.
    return results
      .filter((result) => !result.passed)
      .map((result) => ({
        file: BUNDLE_TEST,
        line: 0,
        message: `${result.name}: ${result.error ?? "failed"}`,
      }));
  } catch (err) {
    return [
      {
        file: BUNDLE_TEST,
        line: 0,
        message: `Could not run the bundle's tests: ${err instanceof Error ? err.message : String(err)}`,
      },
    ];
  } finally {
    await rm(cacheRoot, { recursive: true, force: true });
  }
}

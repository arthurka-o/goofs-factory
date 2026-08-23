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

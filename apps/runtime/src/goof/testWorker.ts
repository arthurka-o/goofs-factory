import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import type { ValidationProblem } from "@goofs/codegen";
import { runGoofTests } from "@goofs/platform-primitives";
import { compileBundle } from "./loader";

/**
 * The child half of {@link ../goof/testRunner.runBundleTests}: compiles a generated bundle and
 * runs its own `logic.test.ts`, in a process that is expendable.
 *
 * Everything model-written executes here and nowhere else. That is the entire point — the
 * parent can kill this process at any moment and lose nothing but a result it was going to
 * treat as a failure anyway, which is what makes a generated `while (true)` a failed round
 * instead of a hung runtime.
 *
 * **Editing this file does not restart `pnpm dev`.** The parent spawns it by path rather than
 * importing it, so it is not in the module graph `tsx watch` watches — touch a file the
 * runtime actually imports. The watcher only sees the module graph, and this file is not
 * in it.
 */

/** Parent → child, once, over IPC. */
export interface TestWorkerRequest {
  files: GoofBundleFiles;
  /** Parent-owned scratch dir. The parent cleans it up, because a killed child cannot. */
  cacheRoot: string;
}

/**
 * Child → parent. The progress messages exist for the timeout path: a parent that killed this
 * process can only say *what* was running if the child said so before it stopped returning.
 */
export type TestWorkerMessage =
  | { type: "progress"; stage: "compiling" }
  | { type: "progress"; stage: "case"; name: string }
  | { type: "done"; problems: ValidationProblem[] };

function send(message: TestWorkerMessage): void {
  process.send?.(message);
}

function problem(message: string): ValidationProblem[] {
  return [{ file: BUNDLE_TEST, line: 0, message }];
}

async function handle(request: TestWorkerRequest): Promise<ValidationProblem[]> {
  send({ type: "progress", stage: "compiling" });

  try {
    const compiled = await compileBundle(request.files, { cacheRoot: request.cacheRoot });

    if (compiled.tests.length === 0) {
      return problem(
        `${BUNDLE_TEST} must default-export an array of test cases; it exported none.`
      );
    }

    const results = await runGoofTests({
      start: compiled.start,
      initialState: compiled.initialState,
      capabilities: compiled.capabilities,
      cases: compiled.tests,
      onCaseStart: (name) => send({ type: "progress", stage: "case", name }),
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
    return problem(
      `Could not run the bundle's tests: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * A goof can leave a timer or an open handle behind, so this exits explicitly rather than
 * waiting for the event loop to drain. Without it a bundle whose `start` set an interval
 * would be indistinguishable from one that hangs, and would burn the parent's whole timeout.
 */
function finish(problems: ValidationProblem[]): void {
  process.send?.({ type: "done", problems } satisfies TestWorkerMessage, () => process.exit(0));
}

// Generated code that throws asynchronously must land as a reported failure, not as a silent
// non-zero exit the parent has to guess at.
process.on("uncaughtException", (err) => {
  finish(problem(`The bundle's tests threw: ${err instanceof Error ? err.message : String(err)}`));
});
process.on("unhandledRejection", (reason) => {
  finish(
    problem(
      `The bundle's tests left a rejected promise: ${reason instanceof Error ? reason.message : String(reason)}`
    )
  );
});

process.on("message", (request: TestWorkerRequest) => {
  void handle(request).then(finish);
});

import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import type { Problem } from "@goofs/types";
import { runGoofTests } from "@goofs/platform-primitives";
import { compileBundle } from "../goof/loader";

/** Editing this file does not restart `pnpm dev`: the parent spawns it by path, so it is outside the `tsx watch` module graph. */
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
  | { type: "done"; problems: Problem[] };

function send(message: TestWorkerMessage): void {
  process.send?.(message);
}

function problem(message: string): Problem[] {
  return [{ file: BUNDLE_TEST, line: 0, message }];
}

async function handle(request: TestWorkerRequest): Promise<Problem[]> {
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

/** A generated bundle can leave a timer or open handle behind, so this exits explicitly; otherwise it would burn the parent's whole timeout. */
function finish(problems: Problem[]): void {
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

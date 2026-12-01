import type { BundleFile, TestFailure } from "./artifacts";

/**
 * Running the generated tests.
 *
 * The harness runs them itself — no model, no tokens. What comes back is the failures
 * and nothing else, because a tool result sits in the context and is re-sent on every
 * later step.
 *
 * The bundle is generated code, so running it is a sandbox decision. That decision is
 * open; the seam is not — the phase only ever sees failures.
 */
export interface TestRunner {
  run(input: { bundle: BundleFile[]; tests: string }): Promise<TestRunResult>;
}

export interface TestRunResult {
  passed: number;
  failed: number;
  /** The failures, and nothing else. */
  failures: TestFailure[];
}

export interface TestRunnerConfig {
  /** The command that runs the tests. */
  command: string[];
  /** Where the bundle and the tests are written before the run. */
  workingDirectory: string;
}

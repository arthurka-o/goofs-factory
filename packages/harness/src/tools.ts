/** Unit D. The tools a session gives the model, over one working copy. */
import type { PlatformId } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import type { BundleFiles, Check, Lookup, RunTests, Tool } from "./ports";

export interface WorkspaceInput {
  /** The working copy. The write and edit tools mutate it; nothing else may. */
  files: BundleFiles;
  check: Check;
  runTests: RunTests;
  lookup: Lookup;
  scenarios: Scenario[];
  platforms: PlatformId[];
  /** False while repairing a fresh build: `logic.test.ts` is then not in the file enum. */
  testsEditable: boolean;
  signal: AbortSignal;
}

export interface Workspace {
  readonly files: BundleFiles;
  /**
   * True once a tool has left some file's contents different from what it was handed. A
   * `write_file` that writes the same bytes back is not a change, so this compares contents
   * rather than counting calls.
   */
  readonly changed: boolean;
  readonly tools: Tool[];
}

export function createWorkspace(_input: WorkspaceInput): Workspace {
  throw new Error("not implemented");
}

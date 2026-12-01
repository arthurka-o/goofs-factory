import {
  tool,
  type Tool,
  type ToolApprovalConfiguration,
  type ToolApprovalStatus,
  type ToolSet,
} from "ai";
import { z } from "zod";
import type { Behaviour, BundleFile } from "./artifacts";
import type { TestRunner } from "./runner";

/**
 * The model's hands.
 *
 * The model has no filesystem and no shell. Everything it can do is one of these.
 *
 * Two rules, both about cost:
 *
 * - **Narrow.** A tool does one thing. There is no "run a command" and no "read any
 *   path" — the model gets exactly the files of the goof it is working on.
 * - **Minimal.** The result is what the model needs and nothing more. A tool result
 *   sits in the context and is re-sent on every later step, so `run_tests` returns the
 *   failures and not the log, and `edit_file` returns "changed" and not the file.
 */

/**
 * The human gate.
 *
 * A tool that changes the tests does not run until the streamer answers. What the
 * streamer is shown is a behaviour diff, never a code diff — a streamer cannot read a
 * code diff and cannot meaningfully approve one.
 *
 * The gate protects the streamer from the model quietly changing what it has to
 * satisfy. When the streamer asks for a test change themselves, no gate is needed —
 * they asked for it.
 */
export interface Approval {
  request(input: ApprovalRequest): Promise<ApprovalResponse>;
}

export interface ApprovalRequest {
  toolName: string;
  /** What the model wants to change, in the streamer's language. */
  summary: string;
  /** The behaviour diff, when the tool is a test change. */
  behaviourDiff?: BehaviourDiff[];
}

export interface ApprovalResponse {
  approved: boolean;
  /** Why not, if not. The model gets this and carries on. */
  reason?: string;
}

/** A proposed change to a behaviour: what it was, and what it would be. */
export interface BehaviourDiff {
  id: string;
  before: Behaviour | null;
  after: Behaviour | null;
}

/** What the tools work on. */
export interface ToolContext {
  /** The files being worked on — the bundle of the version, copied. */
  files: BundleFile[];
  runner: TestRunner;
  approval: Approval;
}

/**
 * The whole toolbox.
 *
 * The model is given the ones its phase needs and no others — the build phase has
 * none, the brainstorm has one.
 */
export interface HarnessTools {
  read_file: Tool;
  edit_file: Tool;
  run_tests: Tool;
  edit_tests: Tool;
  submit_version: Tool;
  update_document: Tool;
}

/**
 * The tools.
 *
 * The return type is written out on every `execute` on purpose: an execute whose body
 * only throws infers `never`, and the SDK's inference collapses with it. That is a
 * wart in the SDK's types, not in this code.
 */
export function createTools(ctx: ToolContext): HarnessTools {
  void ctx;
  return {
    read_file: tool({
      description: "Read one file of the goof's bundle.",
      inputSchema: z.object({ path: z.string() }),
      execute: async (args: { path: string }): Promise<string> => {
        void args;
        throw new Error("not implemented");
      },
    }),
    edit_file: tool({
      description:
        "Change part of one file. Give the exact text to replace and its replacement.",
      inputSchema: z.object({
        path: z.string(),
        oldString: z.string(),
        newString: z.string(),
      }),
      execute: async (args: {
        path: string;
        oldString: string;
        newString: string;
      }): Promise<string> => {
        void args;
        throw new Error("not implemented");
      },
    }),
    run_tests: tool({
      description: "Run the goof's tests. Returns the failures, not the log.",
      inputSchema: z.object({}),
      execute: async (args: object): Promise<string> => {
        void args;
        throw new Error("not implemented");
      },
    }),
    edit_tests: tool({
      description:
        "Change the tests. The streamer is asked first, and sees what changes in plain words.",
      inputSchema: z.object({
        changes: z.array(
          z.object({
            id: z.string(),
            when: z.string(),
            then: z.string(),
          }),
        ),
        summary: z.string(),
      }),
      execute: async (args: {
        changes: { id: string; when: string; then: string }[];
        summary: string;
      }): Promise<string> => {
        void args;
        throw new Error("not implemented");
      },
    }),
    submit_version: tool({
      description: "Submit the changed goof as a new version.",
      inputSchema: z.object({ summary: z.string() }),
      execute: async (args: { summary: string }): Promise<string> => {
        void args;
        throw new Error("not implemented");
      },
    }),
    update_document: tool({
      description:
        "Write a new version of the design document. Only when it is materially better than the current one.",
      inputSchema: z.object({
        detailed: z.array(z.object({ title: z.string(), body: z.string() })),
        preview: z.array(z.object({ title: z.string(), body: z.string() })),
      }),
      execute: async (args: {
        detailed: { title: string; body: string }[];
        preview: { title: string; body: string }[];
      }): Promise<string> => {
        void args;
        throw new Error("not implemented");
      },
    }),
  };
}

/**
 * The gate, in the SDK's shape.
 *
 * `toolApproval` is a call-level configuration and it may be async, so the tool waits
 * for the streamer here, and the model is told the answer either way.
 */
export function gatedTools(ctx: ToolContext): ToolApprovalConfiguration<ToolSet, unknown> {
  void ctx;
  return {
    edit_tests: async (): Promise<ToolApprovalStatus> => "user-approval",
  };
}

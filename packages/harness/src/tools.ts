/** Unit D. The tools a session gives the model, over one working copy. */
import ts from "typescript";
import { z } from "zod";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import type { PlatformId } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import type { BundleFiles, Check, Lookup, Problem, RunTests, Tool } from "./ports";
import { formatProblems } from "./problems";
import { replaceUnique } from "./edit";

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

/**
 * How many changed lines make `edit_file` hand the whole file back. Above it the model's copy
 * of the file has drifted far enough that its next `oldText` is a guess, and a guess costs a
 * step; below it the file is in the conversation already and the echo is pure cost.
 */
const ECHO_FILE_ABOVE_LINES = 8;

export function createWorkspace(input: WorkspaceInput): Workspace {
  const { files, scenarios, platforms, signal } = input;
  const original: BundleFiles = { ...files };
  // The enum is the bundle's own files, and leaving `logic.test.ts` out of it is the mechanism
  // rather than an omission: a round told its test is failing has no way to name the file, so
  // the cheapest fix available to it is not weakening the assertion.
  const path = z.enum(
    Object.keys(files).filter((name) => input.testsEditable || name !== BUNDLE_TEST) as [string, ...string[]]
  );

  return {
    files,
    get changed(): boolean {
      const names = Object.keys(files);
      return names.length !== Object.keys(original).length || names.some((name) => files[name] !== original[name]);
    },
    tools: [
      tool(
        "read_file",
        "The contents of one file in the bundle, exactly as it is now. Read a file before editing it if you are not sure what it says.",
        z.object({ path }),
        ({ path }) => files[path]
      ),
      tool(
        "write_file",
        "Replace a whole file with new contents. For a change to part of a file use edit_file, which is cheaper and tells you what changed.",
        z.object({ path, contents: z.string() }),
        ({ path, contents }) => {
          files[path] = contents;
          return written(`Wrote ${path}, ${contents.split("\n").length} lines.`, path, contents);
        }
      ),
      tool(
        "edit_file",
        "Change one part of one file. oldText is the text as it is in the file now, copied exactly including indentation, and it has to appear only once — so include a line or two either side. An empty newText deletes it. Reports the lines changed and any syntax errors the change introduced.",
        z.object({ path, oldText: z.string(), newText: z.string() }),
        ({ path, oldText, newText }) => {
          const result = replaceUnique(files[path], oldText, newText);
          if (!result.ok) return result.reason;
          files[path] = result.text;
          const echo = result.linesChanged >= ECHO_FILE_ABOVE_LINES ? `\n\n${result.text}` : "";
          const lines = `${result.linesChanged} line${result.linesChanged === 1 ? "" : "s"}`;
          return `${written(`Edited ${path}. ${lines} changed.`, path, result.text)}${echo}`;
        }
      ),
      tool(
        "run_checks",
        "Check the bundle as it stands for anything that would stop it running: missing files, banned APIs, type errors, and approved sentences with no test case. Run it after editing.",
        z.object({}),
        () => show(input.check(files, { scenarios, platforms }), "No problems.")
      ),
      tool(
        "run_tests",
        "Run the bundle's own tests against the files as they stand, and report which cases failed and why. Run it once run_checks is clean.",
        z.object({}),
        async () => show(await input.runTests(files, signal), "Every test passed.")
      ),
      tool(
        "lookup",
        "Look up names in the platform SDK and return their declarations and documentation: methods (chat.onMessage, tts.speak), types (ControlDescriptor, GoofTestCase) and overlay components (Stage, Callout). Use it before calling an API whose exact signature you are unsure of.",
        z.object({ names: z.array(z.string()) }),
        ({ names }) => input.lookup(names)
      ),
    ],
  };
}

/**
 * Wraps a tool's body so arguments that do not fit come back as text the model can correct,
 * rather than as an exception that ends the call. Only a bug in `run` throws.
 */
function tool<S extends z.ZodTypeAny>(
  name: string,
  description: string,
  schema: S,
  run: (args: z.infer<S>) => string | Promise<string>
): Tool {
  return {
    name,
    description,
    inputSchema: schema,
    execute(args: unknown) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`);
        return `${name} was not run: ${problems.join("; ")}`;
      }
      return run(parsed.data);
    },
  };
}

/** What a write or an edit says back: it landed, and whether the file still parses. */
function written(summary: string, name: string, contents: string): string {
  const problems = parseErrors(name, contents);
  if (problems.length === 0) return `${summary} Still parses.`;
  return `${summary} It no longer parses — fix this before doing anything else:\n${problems.join("\n")}`;
}

function show(problems: Problem[], clean: string): string {
  return problems.length === 0 ? clean : formatProblems(problems).join("\n");
}

/**
 * Syntax errors in one file, as `file:line: message`. A parse rather than a typecheck: the
 * damage a replacement does is structural, and a typecheck of the whole bundle costs a
 * thousand times more per edit (measured: 0.22 ms against 277 ms). Five at most, because one
 * lost brace produces a cascade and the first error is the real one.
 */
function parseErrors(name: string, contents: string): string[] {
  const source = ts.createSourceFile(
    name,
    contents,
    ts.ScriptTarget.ES2022,
    false,
    name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const diagnostics = (source as unknown as { parseDiagnostics?: ts.DiagnosticWithLocation[] }).parseDiagnostics ?? [];
  return diagnostics.slice(0, 5).map((diagnostic) => {
    const where =
      diagnostic.start === undefined
        ? name
        : `${name}:${source.getLineAndCharacterOfPosition(diagnostic.start).line + 1}`;
    return `${where}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`;
  });
}

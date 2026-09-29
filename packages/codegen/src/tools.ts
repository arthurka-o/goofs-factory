/**
 * The tool registry the codegen prompt exposes to the model under v2.
 *
 * Under v1 the system prompt inlines the full platform surface — every method on
 * `GoofContext`, every type, every overlay primitive. The model reads most of it once and
 * never again; cold-cache input costs ~30× warm. Under v2 the prompt is a short system
 * message and the model **asks** for the parts of the SDK it wants through these tools. The
 * reasoning trace naturally shows what it asked for and why, which is the visibility win.
 *
 * Each tool is a **named lookup**. One tool with one description (rather than four tools with
 * four descriptions) is the right shape: a fixed description cost per call beats a per-tool
 * one, and the names are short and easy for the model to remember. The argument names
 * (`chat.onMessage`, `twitch.events`, `OverlayPrimitive`) match the same names the v1 prompt
 * used inline, so a model that was trained on the v1 prompt does not have to relearn the API.
 *
 * Backed by the same TypeScript program `surface.ts` already compiles. The drift-resistance
 * argument from `surface.ts:10-31` carries forward: if a method is added to the SDK, every
 * tool that could surface it picks it up on the next process restart. Type-driven discovery
 * stays the source of truth.
 */

import { z } from "zod";
import { createRequire } from "node:module";
import ts from "typescript";

import { contractSurface } from "./surface";
import {
  EditError,
  EDITABLE_BUNDLE_FILES,
  parseCheck,
  replaceInFile,
  type EditSession,
} from "./replace";

/**
 * The shape of a single tool exposed to the model.
 *
 * Kept as a thin interface over the `ai@7` `tool()` helper rather than re-imported, so a
 * caller that wants to swap SDKs can do so without rewriting the registry. The `ai` SDK's
 * `tool()` returns a record with `description`, `inputSchema`, and `execute`; this interface
 * is exactly those three plus our own `name`.
 */
export interface CodegenTool {
  /** What the model types to invoke this tool. Short, kebab-case or dot.case, never a sentence. */
  name: string;
  /** One terse line, in the system prompt on every call. The whole fixed-cost-per-call argument. */
  description: string;
  /** A zod schema — the SDK validates the model's argument and rejects calls that don't match. */
  inputSchema: z.ZodTypeAny;
  /** Returns the tool's answer. The model reads it as the tool result on the next turn. */
  execute: (args: unknown) => Promise<string> | string;
}

/**
 * The one read tool the v2 codegen path exposes to the model.
 *
 * Replaces three earlier tools (`get_member`, `get_type`, `get_overlay_primitive`) that
 * differed only in *which AST node* they walked. From the model's perspective they were
 * three identical "look something up by name" calls, with three prompts to choose between
 * and three boundaries to remember (this is a method, this is a type, this is a component).
 * `lookup(name)` does all three — the result carries a `kind` tag so the model knows what
 * it got, but the call itself is one thing.
 *
 * **Batch shape.** The schema accepts either a single name *or* an array of names. The
 * model picks per call: one name when it's reacting to something it just read, several
 * names when it already knows what it needs. The batch form is the common case at the
 * start of a round (the model has a list of names from the SDK index and asks for them
 * all at once); the single form is the common case mid-flight (it just learned about a
 * new name from a previous result). The lifecycle events stay per-name either way, so
 * the dashboard's row count doesn't change.
 *
 * Names match the SDK's own names: `chat.onMessage`, `ControlDescriptor`, `Stage`. They
 * do not collide across the three sources (`State` lives in `goof-sdk`, `Stage` in
 * `overlay-primitives`), so a single name uniquely identifies what is being asked for.
 *
 * On the AST side, three walkers still exist — `findMemberDeclaration`,
 * `findTypeByName`, the overlay file scan — because they traverse different shapes. They
 * are no longer the *interface* the model sees; they are the *implementation* the
 * unified tool dispatches to. Same cached TS programs, same memoisation, just one entry
 * point.
 *
 * The `kind` tag matters for two reasons. The model's reasoning benefits from knowing
 * "i just read a method's signature" vs "i just read a component's props" — they're
 * different things to think about. And the dashboard uses the tag to colour-code and to
 * decide whether a step is a read or a write.
 */
/**
 * The edit tool a **repair round** gets, replacing "send me the whole bundle again".
 *
 * Built per round rather than exported as a singleton, because it is the only tool in the
 * registry with state: it mutates a working copy, and a working copy that outlived its round
 * would let a failed round's bad edits reach the next one.
 *
 * The argument shape is opencode's (`filePath` / `oldString` / `newString` / `replaceAll`) with
 * the path narrowed to an enum, which is strictly safer: ours cannot name a file outside the
 * bundle, and `logic.test.ts` is not in the enum at all. See `replace.ts` for why that absence
 * is the mechanism rather than an omission.
 */
export function makeEditFileTool(session: EditSession): CodegenTool {
  return {
    name: "edit_file",
    description:
      "Change one part of one file in the bundle. `oldString` is the text as it is in the " +
      "file now — copy it exactly, including indentation — and it has to be unique, so " +
      "include a line or two either side of what you are changing. `logic.test.ts` is not " +
      "editable: the acceptance tests are fixed and a failing test is not fixed by rewriting " +
      "it. Returns what the file looks like after the change, and any parse errors the change " +
      "introduced.",
    inputSchema: z.object({
      file: z.enum(EDITABLE_BUNDLE_FILES).describe("Which bundle file to change."),
      oldString: z
        .string()
        .describe("The text to replace, exactly as it appears in the file now."),
      newString: z
        .string()
        .describe("What it should say instead. Can be an empty string to delete it."),
      replaceAll: z
        .boolean()
        .optional()
        .describe("Change every occurrence instead of requiring a unique one. Default false."),
    }),
    execute: (args) => {
      const { file, oldString, newString, replaceAll } = z
        .object({
          file: z.enum(EDITABLE_BUNDLE_FILES),
          oldString: z.string(),
          newString: z.string(),
          replaceAll: z.boolean().optional(),
        })
        .parse(args);

      const before = session.files[file];
      if (typeof before !== "string") {
        throw new EditError(`${file} is not in this bundle, so there is nothing to edit.`);
      }

      let after: string;
      try {
        after = replaceInFile(before, oldString, newString, {
          ...(replaceAll === undefined ? {} : { replaceAll }),
        });
      } catch (err) {
        // Re-thrown as the tool's own error so the model sees the message rather than a
        // generic failure — the remedy is in the text, and it is the model's only move.
        throw err instanceof EditError ? err : new EditError(String(err));
      }

      session.files[file] = after;
      session.edits++;

      const problems = parseCheck(file, after);
      const changed = changedLines(before, after);
      return [
        `Edited ${file}. ${changed} line${changed === 1 ? "" : "s"} changed.`,
        problems.length > 0
          ? `The file no longer parses — undo or fix this before doing anything else:\n${problems.join("\n")}`
          : `Still parses.`,
        /**
         * The file back, when the change was big enough that the model's copy of it is no
         * longer worth trusting.
         *
         * This is not a nicety. Measured on a failed revision (2026-09-29), a revise round
         * made 24 edits across 12 steps, asked to re-read the file it was editing
         * (`lookup("logic.ts")`, which does not exist and is refused), then spent the rest of
         * its budget editing from text that was one to three edits stale: two calls whose
         * `oldString` was identical to their `newString` and one that broke the parse. It
         * had the file — the tool holds it — and no way to ask for it.
         *
         * Only on a rewrite, because a one-line edit does not invalidate anything: the model
         * still has the surrounding text, and a 200-line body in a tool result on every
         * keystroke-sized change is the cost the whole edit shape exists to avoid.
         */
        changed >= ECHO_FILE_ABOVE_LINES ? `\n\n${after}` : "",
      ]
        .filter((line) => line !== "")
        .join("\n");
    },
  };
}

/**
 * How many changed lines make `edit_file` hand the whole file back.
 *
 * Roughly a quarter of a bundle file. Above it the model's context has drifted far enough that
 * the next `oldString` is a guess, and a guess costs a step; below it the file is in the
 * conversation and the echo is pure cost.
 */
const ECHO_FILE_ABOVE_LINES = 8;

/**
 * How much the edit moved, in lines.
 *
 * **The larger of the two sides, not their sum.** A one-line replacement removes one line and
 * adds one, and reporting 2 for it makes a two-line change and a two-hundred-line rewrite look
 * like the same size — which defeats the point of showing it. `max` reads as "the biggest
 * block that changed", which is what a reader is asking.
 *
 * Reported because the model's next decision depends on it, and so does the round's: a change
 * to one line in a two-hundred-line file is not the same claim as a rewrite, and a repair that
 * quietly replaced everything is exactly the regression the edit tool exists to prevent.
 */
function changedLines(before: string, after: string): number {
  const a = before.split("\n");
  const b = after.split("\n");
  let sameFromStart = 0;
  while (sameFromStart < a.length && sameFromStart < b.length && a[sameFromStart] === b[sameFromStart]) {
    sameFromStart++;
  }
  let sameFromEnd = 0;
  while (
    sameFromEnd < a.length - sameFromStart &&
    sameFromEnd < b.length - sameFromStart &&
    a[a.length - 1 - sameFromEnd] === b[b.length - 1 - sameFromEnd]
  ) {
    sameFromEnd++;
  }
  return Math.max(
    a.length - sameFromStart - sameFromEnd,
    b.length - sameFromStart - sameFromEnd
  );
}

const lookup: CodegenTool = {
  name: "lookup",
  description:
    "Look up one or more names in the SDK and return their documentation and declarations. " +
    "Names can be methods on GoofContext (chat.onMessage, tts.speak, audio.play), " +
    "named types (ControlDescriptor, State, GoofTestCase, Pool), or overlay components " +
    "(Stage, Anchor, Callout, SpeakingAvatar, Ticker). One tool covers all three — " +
    "the result tells you what kind each one is. Use this whenever you need to check a " +
    "method's exact signature, a type's shape, or a component's props before using it. " +
    "Pass an array of names when you already know what you need (e.g. at the start of a " +
    "round, after reading the SDK index); pass a single name when you're reacting to " +
    "something you just learned.",
  inputSchema: z.union([
    z.object({
      name: z.string().describe("The name to look up — e.g. 'chat.onMessage', 'ControlDescriptor', 'Stage'."),
    }),
    z.object({
      names: z
        .array(z.string())
        .min(1)
        .max(20)
        .describe(
          "Names to look up in one call — e.g. ['chat.onMessage', 'state.publish', 'Stage']. " +
            "Use this when you already know what you need; the result has one entry per name, " +
            "in the order you asked."
        ),
    }),
  ]),
  execute: (args: unknown) => {
    const a = args as { name?: string; names?: string[] };
    if (a.names !== undefined) {
      return loadLookupMany(a.names);
    }
    if (a.name !== undefined) {
      return loadLookup(a.name);
    }
    throw new Error("lookup: expected `name` (string) or `names` (string[])");
  },
};

/**
 * Look up several names in one round-trip. Each name is dispatched through the same
 * walkers `loadLookup` uses — the batch is a thin wrapper, not a different path. One
 * name failing does not poison the rest: failed names come back with `kind: "method"` and
 * an empty body plus the error string in `error`, so the model can read one good result
 * and one error in the same response and act on each.
 *
 * Capped at 20 names per call (the schema enforces it). The cap exists because the model
 * has no use case for more, and an unbounded batch could turn one tool call into a wall
 * of text that the next model turn has to wade through.
 */
function loadLookupMany(names: string[]): string {
  const results = names.map((name) => {
    try {
      const body = loadLookup(name);
      const kind = inferKind(name, body);
      return { name, kind, body };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { name, kind: "method" as LookupKind, body: "", error: message };
    }
  });

  // The body is rendered as one fenced block per entry, in input order. The model reads
  // it as multiple results — same way it would if it had called `lookup` four times.
  const blocks = results.map((r) => {
    const header = `// ${r.name}${r.error ? " (error)" : ""}`;
    if (r.error) {
      return [header, "```", `lookup: ${r.error}`, "```"].join("\n");
    }
    // Strip the per-result `// <label>` header that `loadLookup` already wrote, and prepend
    // our own with the original requested name — the inner one is `member: chat.onMessage`
    // etc., which is what the single-call form emits, and the batch caller asked for
    // these names in this order, so the index by name reads naturally.
    return r.body;
  });

  return blocks.join("\n\n");
}

/**
 * Guess the kind of a successful lookup result from its rendered body. The header line
 * `loadLookup` writes (`// member:`, `// type:`, `// overlay primitive:`) names the kind
 * explicitly — we just look it up. This is only used to populate the dashboard's `kind`
 * tag on per-name lifecycle events; the body itself is the source of truth for the model.
 */
function inferKind(name: string, body: string): LookupKind {
  if (body.startsWith(`// overlay primitive:`)) return "component";
  if (body.startsWith(`// type:`)) return "type";
  return "method";
}

/**
 * What `lookup` resolves to — the body the model reads, plus the kind tag so its reasoning
 * (and the dashboard) know what kind of thing it just read.
 *
 * `body` is the rendered text the three old tools produced — JSDoc + declaration in a
 * fenced code block. Same shape so the model's downstream reasoning doesn't change.
 */
type LookupKind = "method" | "type" | "component";

// `LookupResult` is reserved for a future structured-return mode. The batch executor
// below uses an inline shape (kind, body, name, error) and the dashboard consumes the
// rendered string body, not a parsed object — `loadLookup`'s output is what the model
// reads, not what the runtime reads.
// type LookupResult = { kind: LookupKind; body: string };

/**
 * The tool set the v2 codegen path exposes to the model — one read tool, plus the
 * `submit_answer` tool the agent synthesises. The merge from three read tools to one is
 * the v2 cost-reduction move: ~70% smaller tool-description budget on the system prompt
 * per call, and one fewer "which tool do i call" decision per round.
 */
export const codegenTools: CodegenTool[] = [lookup];

const require = createRequire(import.meta.url);

/**
 * Compiler options used for the AST walks the lookup tools run.
 *
 * Same as `surface.ts`'s `EMIT_OPTIONS` — the lookup tools only need the AST; the type
 * checker's only role would be resolving cross-file references, and a hand-walk of
 * interface members is already enough.
 */
const COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  jsx: ts.JsxEmit.ReactJSX,
  declaration: true,
  emitDeclarationOnly: true,
  declarationMap: false,
};

/**
 * The TypeScript program that walks `@goofs/goof-sdk`. Memoized per process — same reasoning
 * as `surface.ts`: a compiler program is expensive to build and cannot change while the
 * process is alive.
 */
let cachedSdkProgram: ts.Program | undefined;

function sdkProgram(): ts.Program {
  if (cachedSdkProgram === undefined) {
    const entry = require.resolve("@goofs/goof-sdk");
    cachedSdkProgram = ts.createProgram({ rootNames: [entry], options: COMPILER_OPTIONS });
  }
  return cachedSdkProgram;
}

/** Same, for `@goofs/overlay-primitives`. */
let cachedOverlayProgram: ts.Program | undefined;

function overlayProgram(): ts.Program {
  if (cachedOverlayProgram === undefined) {
    const entry = require.resolve("@goofs/overlay-primitives");
    cachedOverlayProgram = ts.createProgram({ rootNames: [entry], options: COMPILER_OPTIONS });
  }
  return cachedOverlayProgram;
}

/**
 * A declaration found in the SDK, paired with the JSDoc comment that should travel with it
 * and the `SourceFile` it came from.
 *
 * The `SourceFile` travels alongside the node because `node.getSourceFile()` returns
 * `undefined` when the AST was constructed without a `CompilerHost` — which is exactly the
 * setup `surface.ts` and the lookup tools use, to avoid touching the filesystem. Storing the
 * file once means `gatherJSDoc` does not have to re-find it for every call.
 */
interface LocatedDeclaration {
  node: ts.Node;
  file: ts.SourceFile;
  jsDoc: string;
}

function findMemberDeclaration(path: string): LocatedDeclaration {
  const program = sdkProgram();
  const segments = path.split(".");
  if (segments.length === 0 || segments[0].length === 0) {
    throw new Error(`lookup: '${path}' is not a valid path`);
  }

  /**
   * Walk down the SDK's source files. The first segment is special: the SDK exposes
   * `GoofContext` as the root, and `chat`, `twitch`, `audio`, `controls`, etc. are
   * *members* of it. So a single-segment name that isn't a GoofContext member throws
   * here — `findTypeByName` is what handles single-segment type lookups. Two or three
   * segments deep is enough: every dotted path the model is told about
   * (`chat.onMessage`, `twitch.events.onSubscribe`) follows that shape, and a deeper
   * nesting would mean a member whose type is itself an interface, where the type
   * lookup is the right tool.
   */
  let currentType: LocatedDeclaration | undefined;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const isLast = i === segments.length - 1;

    if (i === 0) {
      // First segment: must be a known GoofContext namespace (`chat`, `twitch`, ...).
      // Single-segment type names (`ControlDescriptor`, `State`) are NOT members — those
      // are top-level types, handled by the type walker above this in `loadLookup`.
      const member = memberOfGoofContext(program, segment);
      if (member === undefined) {
        throw new Error(
          `lookup: '${segment}' is not a GoofContext member; pass single-segment type names to the type walker`
        );
      }
      if (isLast) return member;
      // A `GoofContext` member's *type* is the namespace the next segment descends into —
      // for `chat`, that's the inline `{ onMessage, send }` literal; for `twitch`, that's
      // the named `TwitchContext`. Either way, the next loop iteration walks it.
      const next = nextTypeForDescent(member.node, program, member.file);
      if (next === undefined) {
        throw new Error(
          `lookup: '${segment}' has no descendable type; pass the field's type name to the type walker`
        );
      }
      currentType = next;
      continue;
    }

    /**
     * After the first segment, `currentType` is either an `InterfaceDeclaration` (a top-level
     * type or `TwitchContext`) or an inline `TypeLiteralNode` (the shape of a `GoofContext`
     * member like `chat`). Both expose `.members` and descend the same way.
     */
    if (currentType === undefined) {
      throw new Error(`lookup: '${path}' could not be resolved`);
    }
    const container = currentType.node;
    const containerFile = currentType.file;
    const members = membersOf(container);
    if (members === undefined) {
      throw new Error(
        `lookup: '${segments.slice(0, i).join(".")}' is not a namespace; cannot descend into '${segment}'`
      );
    }
    const member = findMemberIn(members, containerFile, segment);
    if (member === undefined) {
      throw new Error(
        `lookup: '${segments.slice(0, i).join(".")}' has no member named '${segment}'`
      );
    }
    if (isLast) return member;

    /**
     * Descending one further: the member's type must resolve to either a named interface
     * (`twitch.events.onSubscribe` → `TwitchEvents`) or an inline type literal
     * (`twitch.viewers` → inline `{ current(), onChange }`). Anything else means the
     * caller should be using `get_type`.
     */
    const next = nextTypeForDescent(member.node, program, member.file);
    if (next === undefined) {
      throw new Error(
        `lookup: '${segments.slice(0, i + 1).join(".")}' has no descendable type; pass the field's type name to the type walker`
      );
    }
    currentType = next;
  }

  // Unreachable — the loop above either returns or throws on the final segment.
  throw new Error(`get_member: '${path}' could not be resolved`);
}

/**
 * Resolve `name` as a member of {@link GoofContext}. Used when the first segment of a path
 * is not a top-level type (`chat`, `twitch`, `pool`, `audio`, `state`, `controls`, `llm`,
 * `tts`, `random`, `now`, `log`) — those are members of `GoofContext` itself, and a path
 * starting with them should resolve against that interface, not the SDK's top level.
 */
function memberOfGoofContext(program: ts.Program, name: string): LocatedDeclaration | undefined {
  const ctx = findTypeByName(program, "GoofContext");
  if (ctx === undefined) return undefined;
  const members = membersOf(ctx.node);
  if (members === undefined) return undefined;
  return findMemberIn(members, ctx.file, name);
}

/**
 * Find a top-level type (interface or string-literal union) by name in the SDK program.
 *
 * Walks every non-declaration source file (we compile from source, so declarations live
 * alongside their implementations) and returns the first match.
 */
function findTypeByName(program: ts.Program, name: string): LocatedDeclaration | undefined {
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    const match = findTypeByNameInFile(file, name);
    if (match !== undefined) return match;
  }
  return undefined;
}

function findTypeByNameInFile(file: ts.SourceFile, name: string): LocatedDeclaration | undefined {
  let found: LocatedDeclaration | undefined;
  ts.forEachChild(file, (node) => {
    if (found !== undefined) return;
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      found = { node, file, jsDoc: gatherJSDoc(file, node) };
      return;
    }
    if (ts.isTypeAliasDeclaration(node) && node.name.text === name) {
      found = { node, file, jsDoc: gatherJSDoc(file, node) };
      return;
    }
  });
  return found;
}

/**
 * The member list of a container the lookup walks through.
 *
 * Two kinds of containers: a top-level `InterfaceDeclaration` (returns `iface.members`)
 * and a `TypeLiteralNode` (returns `literal.members`) — the latter is the shape a
 * `GoofContext` member like `chat` or `twitch` writes inline. Anything else returns
 * `undefined` and the caller treats it as "not a namespace".
 */
function membersOf(node: ts.Node): readonly ts.TypeElement[] | undefined {
  if (ts.isInterfaceDeclaration(node)) return node.members;
  if (ts.isTypeLiteralNode(node)) return node.members;
  return undefined;
}

/**
 * A single member of a container, looked up by name. Used for both `InterfaceDeclaration`
 * and `TypeLiteralNode` shapes — both expose `TypeElement[]` with `.name`/identifier-style
 * members.
 */
function findMemberIn(
  members: readonly ts.TypeElement[],
  file: ts.SourceFile,
  name: string
): LocatedDeclaration | undefined {
  for (const member of members) {
    if (!member.name) continue;
    if (
      ts.isIdentifier(member.name) &&
      member.name.text === name &&
      (ts.isPropertySignature(member) ||
        ts.isMethodSignature(member) ||
        ts.isCallSignatureDeclaration(member))
    ) {
      return { node: member, file, jsDoc: gatherJSDoc(file, member) };
    }
  }
  return undefined;
}

/**
 * The {@link LocatedDeclaration} to descend into for one more segment of a dotted path.
 *
 * Handles three cases:
 *
 * - The member's type annotation is a plain `TypeReferenceNode` (`twitch` →
 *   `TwitchContext`, `state.publish` → `Partial<TState>` if it were ever direct). The
 *   lookup follows the name.
 * - The member's type annotation is a conditional type — the SDK uses this for the
 *   platform namespaces (`twitch: "twitch" extends TPlatform ? TwitchContext : never`).
 *   The first branch is what a Twitch goof sees; the rest of the union is `never`, so
 *   picking it is the right call. The TypeReferenceNode lives at `conditional.trueType`.
 * - The member's type annotation is an inline `TypeLiteralNode` (the common case for the
 *   namespaces under `GoofContext`: `chat`, `pool`, `tts`, `audio`, `state`, `controls`,
 *   `llm`). The literal is wrapped in a `LocatedDeclaration` so the descent loop's
 *   `membersOf` sees it as a container.
 *
 * Returns `undefined` when none apply — the caller throws with a hint to use `get_type`
 * instead.
 */
function nextTypeForDescent(
  member: ts.Node,
  program: ts.Program,
  file: ts.SourceFile
): LocatedDeclaration | undefined {
  if (!ts.isPropertySignature(member) || !member.type) return undefined;

  if (ts.isTypeReferenceNode(member.type) && ts.isIdentifier(member.type.typeName)) {
    return findTypeByName(program, member.type.typeName.text);
  }
  if (ts.isConditionalTypeNode(member.type)) {
    // Platform namespaces are conditional types like `"twitch" extends TPlatform ?
    // TwitchContext : never`. The interesting branch is the `trueType`; `falseType` is
    // `never` and contributes nothing the lookup can descend into.
    const target = member.type.trueType;
    if (ts.isTypeReferenceNode(target) && ts.isIdentifier(target.typeName)) {
      return findTypeByName(program, target.typeName.text);
    }
  }
  if (ts.isTypeLiteralNode(member.type)) {
    return { node: member.type, file, jsDoc: "" };
  }
  return undefined;
}

/**
 * The named reference a type annotation reaches for.
 *
 * Returns the simple name when the annotation is `Foo`, `Foo<Bar>`, or `Foo | null`, and
 * `undefined` for inline shapes (`{ id: string }`) and arrays. Used by callers that want
 * to know whether a property points at a named type before deciding whether to descend.
 */
function typeReferenceName(node: ts.Node): string | undefined {
  if (!ts.isPropertySignature(node) || !node.type) return undefined;
  if (ts.isTypeReferenceNode(node.type) && ts.isIdentifier(node.type.typeName)) {
    return node.type.typeName.text;
  }
  return undefined;
}

/**
 * Read the JSDoc block immediately preceding `node` and return it as a single string.
 *
 * `getLeadingCommentRanges` returns the trivia before the node as a range; we collect every
 * `/** … *\/` range that is immediately adjacent (no statement between it and the node) and
 * concatenate the comment text. Single-line comments are ignored — JSDoc-only is the rule.
 */
function gatherJSDoc(file: ts.SourceFile, node: ts.Node): string {
  const ranges = ts.getLeadingCommentRanges(file.text, node.pos);
  if (ranges === undefined) return "";
  const pieces: string[] = [];
  for (const range of ranges) {
    if (range.kind !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
    const slice = file.text.slice(range.pos, range.end);
    if (!slice.startsWith("/**")) continue;
    // Strip the `/**` opener, the trailing `*/`, and the per-line ` * ` indent that
    // TypeScript's own JSDoc style uses. The result is a clean paragraph the model can read.
    const body = slice
      .slice(3, slice.length - 2)
      .replace(/^\s*\* ?/gm, "")
      .trim();
    if (body.length > 0) pieces.push(body);
  }
  return pieces.join("\n\n");
}

/**
 * Render a declaration + its JSDoc as text the model can read on the next turn.
 *
 * Wrapped in a single fenced `ts` block — the model reads tool results as plain text, so the
 * fence is the way to keep the model's answer-emit from re-wrapping this in code marks. The
 * fence also signals "this is code, do not narrate around it".
 */
function renderDeclaration(label: string, located: LocatedDeclaration, fenceLang = "ts"): string {
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const body = printer.printNode(
    ts.EmitHint.Unspecified,
    located.node,
    located.node.getSourceFile()
  );
  const jsDoc = located.jsDoc;
  return [
    `// ${label}`,
    "```" + fenceLang,
    jsDoc.length > 0 ? jsDoc + "\n\n" + body.trim() : body.trim(),
    "```",
  ].join("\n");
}

/**
 * The unified `lookup` tool's executor. Tries methods first (most common, and they include
 * the platform namespaces like `twitch.viewers` which the model reaches by dotted path),
 * then named types, then overlay components. The first hit wins.
 *
 * Throws with a readable message when nothing resolves — the agent loop catches that
 * and reports it as a tool failure, which is the right shape for the model to read
 * ("no such name" is more useful than a silent empty result).
 *
 * Returns the rendered body as a string. The `kind` tag is propagated through the
 * `onToolEvent` row so the dashboard can colour-code reads vs writes — but the model
 * only ever sees the body, exactly as the three old tools returned it.
 */
function loadLookup(name: string): string {
  // Method/member path: `<namespace>.<member>`. Same dotted form GoofContext exposes.
  try {
    const located = findMemberDeclaration(name);
    return renderDeclaration(`member: ${name}`, located);
  } catch {
    // fall through to types
  }
  // Named type: top-level interface or type alias in the SDK.
  const sdkProg = sdkProgram();
  const typeLocated = findTypeByName(sdkProg, name);
  if (typeLocated !== undefined) {
    return renderDeclaration(`type: ${name}`, typeLocated);
  }
  // Overlay component: function or variable export from `@goofs/overlay-primitives`.
  const overlayComponent = findOverlayComponent(name);
  if (overlayComponent !== undefined) {
    const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
    const body = printer.printNode(
      ts.EmitHint.Unspecified,
      overlayComponent.node,
      overlayComponent.node.getSourceFile()
    );
    const usage = overlayUsageExample(name);
    const jsDoc = overlayComponent.jsDoc;
    return [
      `// overlay primitive: ${name}`,
      "```tsx",
      jsDoc.length > 0 ? jsDoc + "\n\n" + body.trim() : body.trim(),
      "",
      "// usage",
      usage,
      "```",
    ].join("\n");
  }
  throw new Error(`lookup: no SDK member, type, or overlay component named '${name}'`);
}

/** Pulls out one named export from the overlay package — extracted so `loadLookup` stays linear. */
function findOverlayComponent(name: string): LocatedDeclaration | undefined {
  const program = overlayProgram();
  let located: LocatedDeclaration | undefined;
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    ts.forEachChild(file, (node) => {
      if (located !== undefined) return;
      if (
        (ts.isFunctionDeclaration(node) || ts.isVariableStatement(node)) &&
        namesExport(node, name)
      ) {
        located = { node, file, jsDoc: gatherJSDoc(file, node) };
        return;
      }
      if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
        located = { node, file, jsDoc: gatherJSDoc(file, node) };
      }
    });
    if (located !== undefined) break;
  }
  return located;
}

/**
 * A short name + description for every method, type, and overlay component the model can
 * reach. Built once per process from the same cached AST the lookup tool uses.
 *
 * Used by `prompt.ts` to render the "SDK at a glance" section on cold calls (`bundleFirst`
 * and `tests`). Repair rounds skip it because the prefix cache will have it from round 0
 * — the cost is one miss, not one per call.
 *
 * Roughly 2k tokens for the whole SDK. The model gets the *vocabulary* of what exists
 * without getting the substance of any of it; substance still comes through `lookup`.
 * That prevents the failure mode where a model guesses at a method name (writes
 * `chat.listen` because it doesn't know `chat.onMessage` exists) — the index says "yes
 * there is `chat.onMessage`, fetch it when you need its signature".
 */
export interface SdkIndexEntry {
  /** The name the model would pass to `lookup`. */
  name: string;
  /** `"method" | "type" | "component"`. */
  kind: LookupKind;
  /** First sentence of the JSDoc, or "" if absent. Streamer-facing; trimmed for token economy. */
  description: string;
}

let cachedIndex: SdkIndexEntry[] | undefined;

/**
 * Build the SDK name index. Memoised per process — the AST does not change while the
 * runtime is up.
 *
 * The walk reuses the same helpers `lookup` does (`findMemberDeclaration`,
 * `findTypeByName`, the overlay file scan), so the index and the tool agree on what
 * exists. A method is anything reachable as a dotted path on `GoofContext`; a type is a
 * top-level `InterfaceDeclaration` or `TypeAliasDeclaration`; a component is an overlay
 * export.
 */
export function buildSdkIndex(): SdkIndexEntry[] {
  if (cachedIndex !== undefined) return cachedIndex;
  const entries: SdkIndexEntry[] = [];

  // Methods on GoofContext and its namespaces. We walk the top-level types and any
  // inline type literals whose names match the well-known namespace pattern (`chat`,
  // `twitch`, `pool`, `tts`, `audio`, `state`, `controls`, `llm`).
  const ctxMembers = indexGoofContextMembers();
  for (const m of ctxMembers) entries.push(m);

  // Top-level types — interfaces and type aliases the SDK exports by name.
  const program = sdkProgram();
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    ts.forEachChild(file, (node) => {
      if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
        const name = node.name.text;
        // Skip things already captured as GoofContext members (the namespaces like `chat`
        // are technically types but should be presented as members).
        if (ctxMembers.some((m) => m.name === name)) return;
        entries.push({
          name,
          kind: "type",
          description: firstSentence(gatherJSDoc(file, node)),
        });
      }
    });
  }

  // Overlay components.
  for (const name of overlayExportNames()) {
    entries.push({ name, kind: "component", description: overlayComponentDescription(name) });
  }

  cachedIndex = entries;
  return entries;
}

/**
 * Renders the index as a prompt section the model reads. Three groups (methods, types,
 * components), one line per entry: `name — description`. The model uses this to know what
 * exists; it calls `lookup` to read the substance.
 *
 * Kept terse on purpose: every description costs on every call, and the model doesn't
 * need the signature here — it needs the *name*.
 */
export function renderSdkIndex(index: SdkIndexEntry[] = buildSdkIndex()): string {
  const groups: Record<LookupKind, SdkIndexEntry[]> = {
    method: [],
    type: [],
    component: [],
  };
  for (const entry of index) groups[entry.kind].push(entry);
  for (const kind of Object.keys(groups) as LookupKind[]) {
    groups[kind].sort((a, b) => a.name.localeCompare(b.name));
  }

  const renderGroup = (label: string, kind: LookupKind): string => {
    if (groups[kind].length === 0) return "";
    const lines = groups[kind].map((e) =>
      e.description.length > 0 ? `- \`${e.name}\` — ${e.description}` : `- \`${e.name}\``
    );
    return `### ${label}\n${lines.join("\n")}`;
  };

  return [
    "## SDK at a glance",
    "Names the platform exposes. The substance — signatures, JSDoc, examples — comes from `lookup(name)` when you actually need it.",
    "",
    renderGroup("Methods on GoofContext", "method"),
    renderGroup("Named types", "type"),
    renderGroup("Overlay components", "component"),
  ]
    .filter((line) => line.length > 0)
    .join("\n\n");
}

/** Walk `GoofContext` and the inline-namespace members (`chat`, `twitch`, `pool`, ...). */
function indexGoofContextMembers(): SdkIndexEntry[] {
  const out: SdkIndexEntry[] = [];
  const ctx = findTypeByName(sdkProgram(), "GoofContext");
  if (ctx === undefined) return out;
  const members = membersOf(ctx.node);
  if (members === undefined) return out;
  for (const member of members) {
    if (!member.name || !ts.isIdentifier(member.name)) continue;
    const name = member.name.text;
    if (
      !ts.isPropertySignature(member) &&
      !ts.isMethodSignature(member) &&
      !ts.isCallSignatureDeclaration(member)
    ) {
      continue;
    }
    out.push({ name, kind: "method", description: firstSentence(gatherJSDoc(ctx.file, member)) });
  }
  return out;
}

/** Names exported by the overlay package, in declaration order. */
function overlayExportNames(): string[] {
  const names: string[] = [];
  const program = overlayProgram();
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    ts.forEachChild(file, (node) => {
      if (ts.isFunctionDeclaration(node) && node.name) {
        names.push(node.name.text);
        return;
      }
      if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) names.push(decl.name.text);
        }
      }
      if (ts.isInterfaceDeclaration(node)) {
        names.push(node.name.text);
      }
    });
  }
  return names;
}

/**
 * Pulls the first short description for an overlay component. The well-known ones have
 * JSDoc; the rest fall back to the same usage snippet the lookup tool returns, which is
 * at least informative ("<Foo />").
 */
function overlayComponentDescription(name: string): string {
  const located = findOverlayComponent(name);
  if (located !== undefined) {
    const first = firstSentence(located.jsDoc);
    if (first.length > 0) return first;
  }
  const usage = overlayUsageExample(name);
  return usage.replace(/[<>{}]/g, "").trim() || "";
}

/** First sentence of a JSDoc block, capped to keep the index small. */
function firstSentence(jsdoc: string): string {
  if (jsdoc.length === 0) return "";
  const trimmed = jsdoc.trim();
  // Take the first paragraph (split on blank line), then the first sentence.
  const firstParagraph = trimmed.split(/\n\s*\n/)[0] ?? trimmed;
  const firstSentenceMatch = firstParagraph.match(/^[^.\n]+[.!]/);
  const sentence = (firstSentenceMatch?.[0] ?? firstParagraph).trim();
  return sentence.length > 120 ? sentence.slice(0, 117) + "…" : sentence;
}

function namesExport(node: ts.Node, name: string): boolean {
  if (ts.isFunctionDeclaration(node) && node.name?.text === name) return true;
  if (ts.isVariableStatement(node)) {
    for (const decl of node.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name) return true;
    }
  }
  return false;
}

/**
 * A one-liner showing how an overlay primitive composes in a view.
 *
 * The model is told to read this as the canonical shape; the examples come straight from the
 * hand-written goofs (`goofs/spotlight/view.tsx`, `goofs/bingo/view.tsx`) and match the same
 * shapes the worked example teaches. New primitives extend this switch rather than invent a
 * new pattern — the consistency is what keeps view generation converging.
 */
function overlayUsageExample(name: string): string {
  switch (name) {
    case "Stage":
      return "<Stage><Anchor at=\"bottom-right\">{/* content */}</Anchor></Stage>";
    case "Anchor":
      return "<Anchor at=\"top-center\"><NameTag name=\"X\" /></Anchor>";
    case "Callout":
      return "<Callout title=\"Round 1\" subtitle=\"Pick a winner\">body</Callout>";
    case "SpeakingAvatar":
      return "<SpeakingAvatar as=\"narrator\" imageUrl={url} />";
    case "Board":
      return "<Board rows={5} cols={5} cells={cells} onCell={(id) => {}} />";
    case "Cell":
      return "<Cell label=\"B-7\" marked highlighted />";
    case "Avatar":
      return "<Avatar imageUrl={url} />";
    case "NameTag":
      return "<NameTag name=\"viewer42\" emphasis />";
    case "Subtitle":
      return "<Subtitle text={state.line} />";
    case "StatBar":
      return "<StatBar label=\"viewers\" value={count} max={threshold} />";
    case "Veil":
      return "<Veil>{children}</Veil>";
    case "Stack":
      return "<Stack direction=\"row\" gap=\"sm\">{items}</Stack>";
    case "Panel":
      return "<Panel title=\"score\">{content}</Panel>";
    default:
      return `<${name} />`;
  }
}

// Kept exported so a Phase C consumer can sanity-check the contract without booting ts.
// Re-exported through surface.ts so the registry and the platform emit stay coupled.
export { contractSurface };

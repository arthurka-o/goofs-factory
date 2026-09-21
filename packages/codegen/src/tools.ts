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
 * The tool that loads one member declaration from the SDK.
 *
 * Reaches everything on `GoofContext` (`chat.onMessage`, `pool.create`, `tts.speak`,
 * `llm.generateObject`, `state.publish`, `controls.declare`, `audio.play`, `random`, `now`,
 * `log`), and the platform namespaces (`twitch.viewers`, `twitch.events.onSubscribe`). The
 * returned text is the JSDoc plus the signature of that one member — ~250 tokens for a method
 * with a few overloads, ~400 for a richer type.
 *
 * Argument shape is `<namespace>.<member>` to match the `GoofContext` shape the v1 prompt
 * used inline: `chat.onMessage`, `tts.speak`, `twitch.viewers`. A model that learned the SDK
 * from the v1 prompt reads it as the same surface.
 */
const getMember: CodegenTool = {
  name: "get_member",
  description:
    "Return the JSDoc and signature of one method or property on the SDK, by its GoofContext path. " +
    "Argument is the dotted path — 'chat.onMessage', 'tts.speak', 'twitch.viewers', 'controls.declare', " +
    "'state.publish', 'audio.play', 'llm.generateObject', 'random'. Use this whenever you need to " +
    "check a method's exact signature, its options, or its return type.",
  inputSchema: z.object({
    name: z.string().describe("The dotted GoofContext path of the member, e.g. 'chat.onMessage'."),
  }),
  execute: (args: unknown) => loadMember((args as { name: string }).name),
};

/**
 * The tool that loads one named type's full declaration.
 *
 * Use when the model needs the shape of `State`, `GoofTestCase`, `ControlDescriptor`,
 * `SpeakOptions`, etc. — the parts of the contract that describe *what* a value is rather
 * than *what method to call*.
 */
const getType: CodegenTool = {
  name: "get_type",
  description:
    "Return the JSDoc and declaration of one named type from the SDK. Argument is the type name — " +
    "'State', 'GoofTestCase', 'ControlDescriptor', 'SpeakOptions', 'AudioPlayOptions', " +
    "'ChatMessage', 'Pool', 'Viewer'. Use this for the shapes you read or assert against.",
  inputSchema: z.object({
    name: z.string().describe("The type name, e.g. 'GoofTestCase'."),
  }),
  execute: (args: unknown) => loadType((args as { name: string }).name),
};

/**
 * The tool that loads one overlay primitive's props and a usage example.
 *
 * `Stage`, `Anchor`, `Callout`, `SpeakingAvatar`, `Ticker`, `Button`, etc. The model reads the
 * props + a snippet to know how to compose the view — token cost ~150 each, paid only when the
 * view needs that primitive.
 */
const getOverlayPrimitive: CodegenTool = {
  name: "get_overlay_primitive",
  description:
    "Return the props and a usage example of one overlay primitive. Argument is the component name — " +
    "'Stage', 'Anchor', 'Callout', 'SpeakingAvatar', 'Ticker', 'Button'. Use this when composing the view.",
  inputSchema: z.object({
    name: z.string().describe("The component name, e.g. 'Callout'."),
  }),
  execute: (args: unknown) => loadOverlayPrimitive((args as { name: string }).name),
};

/**
 * The tool set the v2 codegen path exposes to the model.
 *
 * Order is intentional: `get_member` first (the most common look), `get_type` second
 * (less common, but reachable from the same reasoning path), `get_overlay_primitive` last
 * (only relevant on the bundle call, but paid for on every call shape — see Phase C note on
 * description cost). The model's tool-use prompts tend to mirror the order tools were
 * declared, which is why this ordering matters more than it looks.
 */
export const codegenTools: CodegenTool[] = [getMember, getType, getOverlayPrimitive];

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
    throw new Error(`get_member: '${path}' is not a valid path`);
  }

  /**
   * Walk down the SDK's source files. The first segment is special: the v1 prompt exposes
   * `GoofContext` as the root, and `chat`, `twitch`, `audio`, `controls`, etc. are
   * *members* of it rather than top-level types. So we try the segment as a top-level type
   * first (catches `TwitchContext`, `RaidEvent`, etc.) and, on miss, fall back to treating
   * it as a member of `GoofContext`. Every later segment is a member of whatever the
   * previous step resolved.
   *
   * Two or three segments deep is enough: every dotted path the model is told about
   * (`chat.onMessage`, `twitch.events.onSubscribe`) follows that shape, and a deeper
   * nesting would mean a member whose type is itself an interface, where `get_type` is the
   * right tool.
   */
  let currentType: LocatedDeclaration | undefined;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const isLast = i === segments.length - 1;

    if (i === 0) {
      // First segment: resolve against the SDK's top-level types, with `GoofContext` as a
      // fallback for the namespace members (`chat`, `twitch`, etc.). The first segment may
      // be either a type itself (`TwitchContext`, `ControlDescriptor`) or a member of
      // `GoofContext` — both are valid starting points for a dotted path.
      currentType = findTypeByName(program, segment);
      if (currentType === undefined) {
        const member = memberOfGoofContext(program, segment);
        if (member === undefined) {
          throw new Error(`get_member: SDK has no top-level type or GoofContext member named '${segment}'`);
        }
        if (isLast) return member;
        // A `GoofContext` member's *type* is the namespace the next segment descends into —
        // for `chat`, that's the inline `{ onMessage, send }` literal; for `twitch`, that's
        // the named `TwitchContext`. Either way, the next loop iteration walks it.
        const next = nextTypeForDescent(member.node, program, member.file);
        if (next === undefined) {
          throw new Error(
            `get_member: '${segment}' has no descendable type; use get_type on its name`
          );
        }
        currentType = next;
        continue;
      }
      if (isLast) return currentType;
      continue;
    }

    /**
     * After the first segment, `currentType` is either an `InterfaceDeclaration` (a top-level
     * type or `TwitchContext`) or an inline `TypeLiteralNode` (the shape of a `GoofContext`
     * member like `chat`). Both expose `.members` and descend the same way.
     */
    if (currentType === undefined) {
      throw new Error(`get_member: '${path}' could not be resolved`);
    }
    const container = currentType.node;
    const containerFile = currentType.file;
    const members = membersOf(container);
    if (members === undefined) {
      throw new Error(
        `get_member: '${segments.slice(0, i).join(".")}' is not a namespace; cannot descend into '${segment}'`
      );
    }
    const member = findMemberIn(members, containerFile, segment);
    if (member === undefined) {
      throw new Error(
        `get_member: '${segments.slice(0, i).join(".")}' has no member named '${segment}'`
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
        `get_member: '${segments.slice(0, i + 1).join(".")}' has no descendable type; use get_type on the field's name`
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
function renderDeclaration(label: string, located: LocatedDeclaration): string {
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const body = printer.printNode(
    ts.EmitHint.Unspecified,
    located.node,
    located.node.getSourceFile()
  );
  const jsDoc = located.jsDoc;
  return [
    `// ${label}`,
    "```ts",
    jsDoc.length > 0 ? jsDoc + "\n\n" + body.trim() : body.trim(),
    "```",
  ].join("\n");
}

/**
 * Returns the JSDoc + signature of one member declaration.
 *
 * `path` is the same dotted form `GoofContext` exposes (`chat.onMessage`, `twitch.viewers`).
 * Throws with a readable message when the path does not resolve — the agent loop catches
 * that and reports it as a tool failure, which is the right shape for the model to read
 * ("no such member" is more useful than a silent empty result).
 */
function loadMember(name: string): string {
  const located = findMemberDeclaration(name);
  return renderDeclaration(`member: ${name}`, located);
}

/** Returns the JSDoc + full declaration of one named type. */
function loadType(name: string): string {
  const program = sdkProgram();
  const located = findTypeByName(program, name);
  if (located === undefined) {
    throw new Error(`get_type: SDK has no type named '${name}'`);
  }
  return renderDeclaration(`type: ${name}`, located);
}

/** Returns one overlay primitive's props + a usage snippet. */
function loadOverlayPrimitive(name: string): string {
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
  if (located === undefined) {
    throw new Error(`get_overlay_primitive: overlay has no export named '${name}'`);
  }
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const body = printer.printNode(
    ts.EmitHint.Unspecified,
    located.node,
    located.node.getSourceFile()
  );
  const usage = overlayUsageExample(name);
  const jsDoc = located.jsDoc;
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

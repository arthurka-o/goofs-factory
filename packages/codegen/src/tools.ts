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
 *
 * **Status: scaffold.** Wired into a feature branch; not yet on a codegen path. Phase C in
 * `docs/The Generation Prompt.md` is the build-out plan.
 */

import { z } from "zod";
import { dirname, relative } from "node:path";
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

/**
 * Compile-time / runtime hook for the SDK.
 *
 * The same `require.resolve` trick `surface.ts` uses, isolated here so the tool's loading
 * path can be tested without booting the codegen package's full TS program. Memoized on the
 * package entry so two `get_member('chat.onMessage')` calls in the same round hit one
 * compiler program.
 */
let cachedProgram: { program: ts.Program; checker: ts.TypeChecker; sourceFiles: readonly ts.SourceFile[] } | undefined;

function getProgram(): { program: ts.Program; checker: ts.TypeChecker; sourceFiles: readonly ts.SourceFile[] } {
  if (cachedProgram !== undefined) return cachedProgram;
  // TODO: hoist this into the codegen package's existing compiler infrastructure.
  // The placeholder body is intentionally not yet wired — Phase C lands this.
  throw new Error("getProgram() not yet implemented; Phase C scaffold.");
}

/**
 * Returns the JSDoc + signature of one member declaration.
 *
 * Walks every interface in the SDK's source, finds the one whose `.<member>` matches the
 * dotted path, and returns its `ts.SignatureDeclaration`-shaped declaration as text. The
 * implementation is the same shape `surface.ts:154-186` already uses for the per-platform
 * file emission; that helper is the right place to live, and `tools.ts` calls into it rather
 * than re-walking the AST.
 */
function loadMember(name: string): string {
  // TODO(Phase C): implement via surface.ts' declaredMembers + a focused emit of one
  // signature. The placeholder is enough for the registry to typecheck.
  throw new Error(`loadMember('${name}') not yet implemented; Phase C scaffold.`);
}

/** Returns the JSDoc + full declaration of one named type. */
function loadType(name: string): string {
  // TODO(Phase C): walk the AST for a TypeAliasDeclaration or InterfaceDeclaration whose
  // name matches, return the declaration as text. Same machinery as loadMember.
  throw new Error(`loadType('${name}') not yet implemented; Phase C scaffold.`);
}

/** Returns one overlay primitive's props + a usage snippet. */
function loadOverlayPrimitive(name: string): string {
  // TODO(Phase C): emit just the .d.ts for `packages/overlay-primitives/src/<name>.tsx`,
  // wrapped in the same format `contractSurface` uses.
  throw new Error(`loadOverlayPrimitive('${name}') not yet implemented; Phase C scaffold.`);
}

// Kept exported so a Phase C consumer can sanity-check the contract without booting ts.
// Re-exported through surface.ts so the registry and the platform emit stay coupled.
export { contractSurface };

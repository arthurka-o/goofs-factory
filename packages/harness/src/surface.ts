/**
 * Unit C. The half of every prompt that describes the platform, derived from the packages
 * themselves so a prompt can never promise a contract that no longer exists.
 *
 * Declarations rather than source: signatures and doc comments carry the contract, bodies are
 * noise the model pays for by the token. One compiler program per package emits them, and every
 * question the slots ask — capabilities, control kinds, what a name declares — is read back out
 * of that emitted text.
 */
import { createRequire } from "node:module";
import { dirname, relative } from "node:path";
import ts from "typescript";
import { IMPLEMENTED_CAPABILITIES, type GoofCapability, type PlatformId } from "@goofs/goof-sdk";
import type { Lookup } from "./ports";

/** The prompt slots this module computes. Plain text, all of it. */
export interface SurfaceSlots {
  /** Declarations of `goof-sdk` and `overlay-primitives`, for the platforms picked. */
  surface: string;
  /** Every declaration's name and first sentence, so the model knows what it can look up. */
  sdk_index: string;
  /** The `goof-sdk` testing declarations, for the calls that write `logic.test.ts`. */
  testing_surface: string;
  /** The capabilities that have something behind them, one per line. */
  capabilities: string;
  /** Every control kind the panel can render, one per line. */
  controls: string;
  /** The sentence stating which platform the goof targets. */
  platforms: string;
}

const require = createRequire(import.meta.url);

/** Packages a bundle may import from. Nothing else resolves inside a generated bundle. */
const CONTRACT_PACKAGES = ["@goofs/goof-sdk", "@goofs/overlay-primitives"] as const;

/** Files describing one platform's namespace: in the surface only for a goof that picked it. */
const PLATFORM_FILES: Record<PlatformId, readonly string[]> = { twitch: ["twitch.ts", "twitch.d.ts"] };

/** Review apparatus for us, not contract text for a goof author: a marker points at a repo path. */
export const PROVENANCE_MARKERS = ["measured:", "observed:", "inferred:", "decided:"] as const;

/** Line-leading only, so a marker used as a word mid-sentence stays one. */
function stripMarkers(text: string): string {
  const markers = PROVENANCE_MARKERS.join("|");
  return text.replace(new RegExp(`^([ \\t]*(?:/\\*+|\\*+|//))[ \\t]*(?:${markers})[ \\t]*`, "gm"), "$1 ");
}

const EMIT: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  skipLibCheck: true,
  declaration: true,
  emitDeclarationOnly: true,
  removeComments: false,
};

const emitted = new Map<string, Map<string, string>>();

/** Every `.d.ts` reachable from a package's entry point, relative to its source directory. */
function declarationsOf(packageName: string): Map<string, string> {
  const cached = emitted.get(packageName);
  if (cached) return cached;
  const entry = require.resolve(packageName);
  const files = new Map<string, string>();
  const host = ts.createCompilerHost(EMIT, true);
  host.writeFile = (fileName, text) => files.set(relative(dirname(entry), fileName), text);
  const program = ts.createProgram({ rootNames: [entry], options: EMIT, host });
  const result = program.emit(undefined, undefined, undefined, true);
  if (result.diagnostics.length > 0 || files.size === 0) {
    const reasons = result.diagnostics.map((d) => `  ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
    throw new Error(`Cannot describe ${packageName} — it emits no declarations:\n${reasons.join("\n")}`);
  }
  emitted.set(packageName, files);
  return files;
}

/** One name the surface can answer for: its declaration, its doc comment, that comment's first sentence. */
interface Entry {
  node: ts.Node;
  text: string;
  summary: string;
}

function entry(node: ts.Node, file: ts.SourceFile): Entry {
  const docs = ts.getLeadingCommentRanges(file.text, node.pos) ?? [];
  const doc = docs.filter((range) => file.text.startsWith("/**", range.pos)).at(-1);
  const text = file.text.slice(doc?.pos ?? node.getStart(file), node.end).trim();
  const comment = (text.match(/^\/\*\*([\s\S]*?)\*\//)?.[1] ?? "").replace(/^[ \t]*\* ?/gm, "").trim();
  const first = comment.split(/\n\s*\n/)[0];
  const sentence = (first.match(/^.+?\.(?=\s|$)/s)?.[0] ?? first.split("\n")[0]).replace(/\s+/g, " ");
  return { node, text, summary: sentence.length > 140 ? `${sentence.slice(0, 137)}…` : sentence };
}

function declaredNames(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((d) => d.name).filter(ts.isIdentifier).map((n) => n.text);
  }
  if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isFunctionDeclaration(statement)) {
    return statement.name ? [statement.name.text] : [];
  }
  return [];
}

/** The members of an interface, or the literals of a string union — the two shapes the slots ask about. */
function memberNames(names: Map<string, Entry>, typeName: string): Set<string> {
  const node = names.get(typeName)?.node;
  const members = new Set<string>();
  if (node && ts.isTypeAliasDeclaration(node) && ts.isUnionTypeNode(node.type)) {
    for (const member of node.type.types)
      if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) members.add(member.literal.text);
  } else if (node && ts.isInterfaceDeclaration(node)) {
    for (const member of node.members)
      if (member.name && ts.isIdentifier(member.name)) members.add(member.name.text);
  }
  if (members.size === 0) throw new Error(`Cannot read ${typeName} from the declarations.`);
  return members;
}

/**
 * The capabilities that have something behind them, as opposed to the ones that have a name.
 * `twitch:*` needs one notch finer than the namespace: only for a goof that picked Twitch, and
 * only where `TwitchContext` declares the member.
 */
function implementedCapabilities(platforms: readonly PlatformId[], names: Map<string, Entry>): GoofCapability[] {
  const context = memberNames(names, "GoofContext");
  const picked = context.has("twitch") && platforms.includes("twitch");
  const twitch = picked ? memberNames(names, "TwitchContext") : new Set<string>();
  const prefix = "twitch:";
  return IMPLEMENTED_CAPABILITIES.filter((capability) =>
    capability.startsWith(prefix) ? twitch.has(capability.slice(prefix.length)) : context.has(capability.split(":")[0])
  );
}

function describePlatforms(platforms: readonly PlatformId[]): string {
  if (platforms.length === 0) {
    return "This goof targets no specific streaming platform — only the neutral core (chat, its own state, controls, voice, and the language model) is available.";
  }
  const labels = platforms.map((platform) => platform[0].toUpperCase() + platform.slice(1)).join(" and ");
  return `This goof targets ${labels}. ${labels}-specific reach (viewer count, stream lifecycle, raids, follows, subs, cheers) is available; anything specific to another platform is not.`;
}

/** Memoized per platform set: it costs a compiler program per package and cannot change while the process lives. */
const built = new Map<string, { slots: SurfaceSlots; names: Map<string, Entry> }>();

function build(platforms: readonly PlatformId[]): { slots: SurfaceSlots; names: Map<string, Entry> } {
  const key = [...platforms].sort().join(",");
  const cached = built.get(key);
  if (cached) return cached;

  const skip = new Set<string>();
  for (const platform of Object.keys(PLATFORM_FILES) as PlatformId[])
    if (!platforms.includes(platform)) for (const file of PLATFORM_FILES[platform]) skip.add(file);

  const names = new Map<string, Entry>();
  const blocks: string[] = [];
  for (const packageName of CONTRACT_PACKAGES) {
    const files = declarationsOf(packageName);
    // Sorted, so one tree always renders byte-identical prompt text — the vendor's prefix cache
    // and any comparison between two runs both depend on it.
    for (const path of [...files.keys()].sort()) {
      if (skip.has(path)) continue;
      const text = stripMarkers(files.get(path)!);
      blocks.push(`// ===== ${packageName}/${path} =====\n${text.trim()}`);
      const file = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022);
      for (const statement of file.statements)
        for (const name of declaredNames(statement)) if (!names.has(name)) names.set(name, entry(statement, file));
    }
  }

  const testing = declarationsOf("@goofs/goof-sdk").get("testing.d.ts");
  if (!testing) throw new Error("@goofs/goof-sdk no longer emits testing.d.ts.");

  const result = {
    names,
    slots: {
      surface: blocks.join("\n\n"),
      sdk_index: [...names]
        .map(([name, { summary }]) => `- \`${name}\`${summary === "" ? "" : ` — ${summary}`}`)
        .sort()
        .join("\n"),
      testing_surface: stripMarkers(testing).trim(),
      capabilities: implementedCapabilities(platforms, names).map((capability) => `- ${capability}`).join("\n"),
      controls: [...memberNames(names, "ControlKind")].sort().map((kind) => `- ${kind}`).join("\n"),
      platforms: describePlatforms(platforms),
    },
  };
  built.set(key, result);
  return result;
}

export function deriveSurface(platforms: readonly PlatformId[]): SurfaceSlots {
  return build(platforms).slots;
}

/** Declarations for the named members, from the same index the surface is rendered from. */
export function createLookup(platforms: readonly PlatformId[]): Lookup {
  const { names } = build(platforms);
  const miss = (name: string) =>
    `No declaration named ${name}. Closest: ${closest(name, names.keys()).join(", ") || "none"}.`;
  return (wanted) => wanted.map((name) => names.get(name)?.text ?? miss(name)).join("\n\n");
}

/** The names nearest a miss — longest shared prefix — so a typo costs one call, not a guess. */
function closest(name: string, candidates: Iterable<string>): string[] {
  const wanted = name.toLowerCase();
  return [...candidates]
    .map((candidate) => {
      const other = candidate.toLowerCase();
      let shared = 0;
      while (shared < wanted.length && wanted[shared] === other[shared]) shared++;
      return { candidate, shared };
    })
    .filter(({ shared }) => shared >= 3)
    .sort((a, b) => b.shared - a.shared || (a.candidate < b.candidate ? -1 : 1))
    .slice(0, 3)
    .map(({ candidate }) => candidate);
}

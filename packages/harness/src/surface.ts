/**
 * Unit C. The half of every prompt that describes the platform, derived from the packages
 * themselves so a prompt can never promise a contract that no longer exists.
 *
 * Declarations rather than source: signatures and doc comments carry the contract, bodies are
 * noise the model pays for by the token. One compiler program per package emits them, and the
 * questions the other slots ask — capabilities, control kinds — are read back out of that
 * emitted text.
 */
import { createRequire } from "node:module";
import { dirname, relative } from "node:path";
import ts from "typescript";
import { IMPLEMENTED_CAPABILITIES, type PlatformId } from "@goofs/goof-sdk";
import { abiCapabilityTokens, type IntegrationAbi } from "@goofs/goof-sdk/abi";

/** The prompt slots this module computes. Plain text, all of it. */
export interface SurfaceSlots {
  /** Declarations of `goof-sdk` and `overlay-primitives`, for the platforms picked. */
  surface: string;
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

/** One name the declarations declare: the node, and its text with its doc comment. */
interface Entry {
  node: ts.Node;
  text: string;
}

function entry(node: ts.Node, file: ts.SourceFile): Entry {
  const docs = ts.getLeadingCommentRanges(file.text, node.pos) ?? [];
  const doc = docs.filter((range) => file.text.startsWith("/**", range.pos)).at(-1);
  return { node, text: file.text.slice(doc?.pos ?? node.getStart(file), node.end).trim() };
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
 * The capabilities a goof may declare: the neutral ones the context still implements itself,
 * then one token per function the picked integrations offer. A token whose prefix belongs to a
 * registered integration is never listed from the hand-written set — the ABI is the authority
 * for those.
 */
function capabilityTokens(picked: readonly IntegrationAbi[], names: Map<string, Entry>): string[] {
  const context = memberNames(names, "GoofContext");
  const prefixes = registered.map((abi) => `${abi.id}:`);
  const neutral = IMPLEMENTED_CAPABILITIES.filter(
    (capability) =>
      !prefixes.some((prefix) => capability.startsWith(prefix)) &&
      context.has(capability.split(":")[0])
  );
  return [...neutral, ...picked.flatMap(abiCapabilityTokens)];
}

function describePlatforms(
  platforms: readonly PlatformId[],
  picked: readonly IntegrationAbi[]
): string {
  if (platforms.length === 0) {
    return "This goof targets no specific streaming platform — only the neutral core (chat, its own state, controls, voice, and the language model) is available.";
  }
  const labels = picked.map((abi) => abi.label).join(" and ");
  return `This goof targets ${labels}. ${picked.map((abi) => abi.summary).join(" ")}`;
}

/**
 * The integrations this deployment offers, registered once at boot. The harness reads the set
 * and never learns a name: which declaration files a platform contributes and which capability
 * tokens it offers both come from the ABI.
 */
let registered: readonly IntegrationAbi[] = [];

/** Registering changes what a surface renders, so the memoized slots are dropped. */
export function registerIntegrations(abis: readonly IntegrationAbi[]): void {
  registered = [...abis];
  built.clear();
}

export function registeredIntegrations(): readonly IntegrationAbi[] {
  return registered;
}

/** Memoized per platform set: it costs a compiler program per package and cannot change while the process lives. */
const built = new Map<string, SurfaceSlots>();

function build(platforms: readonly PlatformId[]): SurfaceSlots {
  // A platform named twice is one platform: the runtime keeps whatever the client sent.
  const unique = [...new Set(platforms)];
  const key = [...unique].sort().join(",");
  const cached = built.get(key);
  if (cached) return cached;

  if (registered.length === 0) {
    throw new Error(
      "No integration is registered, so no surface can be derived — call registerIntegrations([...]) first."
    );
  }

  const picked = registered.filter((abi) => unique.includes(abi.id as PlatformId));
  const missing = unique.filter((platform) => !picked.some((abi) => abi.id === platform));
  if (missing.length > 0) {
    throw new Error(
      `No integration is registered for ${missing.join(", ")}. Registered: ` +
        `${registered.map((abi) => abi.id).join(", ") || "none"}.`
    );
  }

  // An integration's declarations are in the surface only for a goof that picked it: the ABI
  // names the files, and a registered integration nobody picked contributes nothing.
  const skip = new Set<string>(
    registered
      .filter((abi) => !unique.includes(abi.id as PlatformId))
      .flatMap((abi) => abi.declarations)
  );

  const names = new Map<string, Entry>();
  const blocks: string[] = [];
  const emittedPaths = new Set<string>();
  for (const packageName of CONTRACT_PACKAGES) {
    const files = declarationsOf(packageName);
    // Sorted, so one tree always renders byte-identical prompt text — the vendor's prefix cache
    // and any comparison between two runs both depend on it.
    for (const path of [...files.keys()].sort()) {
      emittedPaths.add(path);
      if (skip.has(path)) continue;
      const text = stripMarkers(files.get(path)!);
      blocks.push(`// ===== ${packageName}/${path} =====\n${text.trim()}`);
      const file = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022);
      for (const statement of file.statements)
        for (const name of declaredNames(statement)) if (!names.has(name)) names.set(name, entry(statement, file));
    }
  }

  // A name no contract package emits is a typo, and a typo means the declarations this ABI
  // contributes are never skipped — a neutral goof would be shown them.
  for (const abi of registered) {
    for (const declaration of abi.declarations) {
      if (emittedPaths.has(declaration)) continue;
      throw new Error(
        `${abi.id}: the ABI names the declaration "${declaration}", which neither ` +
          `${CONTRACT_PACKAGES.join(" nor ")} emits.`
      );
    }
  }

  const testing = declarationsOf("@goofs/goof-sdk").get("testing.d.ts");
  if (!testing) throw new Error("@goofs/goof-sdk no longer emits testing.d.ts.");

  const slots: SurfaceSlots = {
    surface: blocks.join("\n\n"),
    testing_surface: stripMarkers(testing).trim(),
    capabilities: capabilityTokens(picked, names).map((capability) => `- ${capability}`).join("\n"),
    controls: [...memberNames(names, "ControlKind")].sort().map((kind) => `- ${kind}`).join("\n"),
    platforms: describePlatforms(unique, picked),
  };
  built.set(key, slots);
  return slots;
}

export function deriveSurface(platforms: readonly PlatformId[]): SurfaceSlots {
  return build(platforms);
}

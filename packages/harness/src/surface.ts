import { createRequire } from "node:module";
import { dirname, relative } from "node:path";
import ts from "typescript";
import type { PickedId } from "@goofs/goof-sdk";
import type { DriverInfo } from "@goofs/goof-sdk/driver";

/** The prompt slots this module computes. Plain text, all of it. */
export interface SurfaceSlots {
  /** Declarations of `goof-sdk` and `overlay-primitives`, for the drivers picked. */
  surface: string;
  /** The `goof-sdk` testing declarations, for the calls that write `logic.test.ts`. */
  testing_surface: string;
  /** The groups a goof can reach, one per line. */
  reach: string;
  /** Every control kind the panel can render, one per line. */
  controls: string;
  /** The sentence stating which drivers the goof picked. */
  picked: string;
}

const require = createRequire(import.meta.url);

/** Packages a bundle may import from. Nothing else resolves inside a generated bundle. */
export const CONTRACT_PACKAGES = ["@goofs/goof-sdk", "@goofs/overlay-primitives"] as const;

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
 * The context members the prompt covers in prose: `state`, `controls`, `random`, `now`, `log`.
 * Covered in prose by system-code.md, and by the always-free line in the triage prompts.
 */
const IN_PROSE = new Set(["state", "controls", "random", "now", "log"]);

/** The groups a goof can reach: the context members, less the ones in prose, plus the drivers picked. */
function reachLines(names: Map<string, Entry>, chosen: readonly DriverInfo[]): string[] {
  const registeredIds = new Set<string>(registered.map((info) => info.id));
  const core = [...memberNames(names, "GoofContext")]
    .filter((member) => !IN_PROSE.has(member) && !registeredIds.has(member))
    .sort();
  return [...core, ...chosen.map((info) => info.id)].map((member) => `- goof.${member}`);
}

function describePicked(picked: readonly PickedId[], chosen: readonly DriverInfo[]): string {
  if (picked.length === 0) {
    return "This goof picked no driver: everything it can reach is in the neutral core.";
  }
  const labels = chosen.map((info) => info.label).join(" and ");
  return `This goof picked ${labels}. ${chosen.map((info) => info.summary).join(" ")}`;
}

/**
 * Memoized slots stay valid only while the process lives; each driver costs a compiler program per package.
 * Registering drivers drops the memoized slots.
 */
let registered: readonly DriverInfo[] = [];

/** Registering changes what a surface renders, so the memoized slots are dropped. */
export function registerDrivers(drivers: readonly DriverInfo[]): void {
  registered = [...drivers];
  built.clear();
}

export function registeredDrivers(): readonly DriverInfo[] {
  return registered;
}

/** Memoized per picked set: it costs a compiler program per package and cannot change while the process lives. */
const built = new Map<string, SurfaceSlots>();

function build(picked: readonly PickedId[]): SurfaceSlots {
  // A driver named twice is one driver: the runtime keeps whatever the client sent.
  const unique = [...new Set(picked)];
  const key = [...unique].sort().join(",");
  const cached = built.get(key);
  if (cached) return cached;

  if (registered.length === 0) {
    throw new Error(
      "No driver is registered, so no surface can be derived — call registerDrivers([...]) first."
    );
  }

  const chosen = registered.filter((info) => unique.includes(info.id));
  const missing = unique.filter((id) => !chosen.some((info) => info.id === id));
  if (missing.length > 0) {
    throw new Error(
      `No driver is registered for ${missing.join(", ")}. Registered: ` +
        `${registered.map((info) => info.id).join(", ") || "none"}.`
    );
  }

  // A driver's declarations are in the surface only for a goof that picked it: the driver info
  // names the files, and a registered driver nobody picked contributes nothing.
  const skip = new Set<string>(
    registered.filter((info) => !unique.includes(info.id)).flatMap((info) => info.declarations)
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

  // A name no contract package emits is a typo, and a typo means the declarations this driver
  // contributes are never skipped — a neutral goof would be shown them.
  for (const info of registered) {
    for (const declaration of info.declarations) {
      if (emittedPaths.has(declaration)) continue;
      throw new Error(
        `${info.id}: the driver names the declaration "${declaration}", which neither ` +
          `${CONTRACT_PACKAGES.join(" nor ")} emits.`
      );
    }
  }

  const testing = declarationsOf("@goofs/goof-sdk").get("testing.d.ts");
  if (!testing) throw new Error("@goofs/goof-sdk no longer emits testing.d.ts.");

  const slots: SurfaceSlots = {
    surface: blocks.join("\n\n"),
    testing_surface: stripMarkers(testing).trim(),
    reach: reachLines(names, chosen).join("\n"),
    controls: [...memberNames(names, "ControlKind")].sort().map((kind) => `- ${kind}`).join("\n"),
    picked: describePicked(unique, chosen),
  };
  built.set(key, slots);
  return slots;
}

export function deriveSurface(picked: readonly PickedId[]): SurfaceSlots {
  return build(picked);
}

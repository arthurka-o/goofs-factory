import { createRequire } from "node:module";
import { dirname, relative } from "node:path";
import ts from "typescript";
import {
  IMPLEMENTED_CAPABILITIES,
  type GoofCapability,
  type PlatformId,
} from "@goofs/goof-sdk";

/**
 * The half of the prompt that describes the platform: every type a bundle is written
 * against, and every component a view may render.
 *
 * It is **derived from the packages themselves**, never transcribed. A hand-written copy of
 * the contract is a second source of truth that drifts silently — and the failure it produces
 * is the worst kind here, because a model prompted with a stale surface writes bundles that
 * are wrong in exactly the way the prompt taught it to be, and the repair loop then burns its
 * whole budget arguing with `tsc` about a method the prompt promised exists.
 *
 * Declarations rather than source: signatures and doc comments carry the contract, bodies
 * are noise the model pays for by the token. `checkBundleShape`'s implementation teaches a
 * goof author nothing; the comment above `SpeakOptions.await` teaches them the one thing
 * they cannot infer from its type.
 *
 * The comments are the point, and not an accident of the mechanism. Most of what a goof
 * author has to get right is unstateable in a type — that `pickRandom` returning null is
 * normal rather than exceptional, that `publish` replaces an array instead of merging it,
 * that a voice name is a role the streamer binds and not a vendor's id. Those are all written
 * down already, next to the types they constrain, because a human reading this package needed
 * them too.
 */

const require = createRequire(import.meta.url);

/**
 * Packages a bundle may import from. Nothing else resolves inside a generated bundle.
 *
 * Both are dependencies of this package purely so their source can be located and read —
 * nothing here imports `@goofs/overlay-primitives` at runtime, it being a React library and
 * this a Node package. But it is genuinely part of the contract this package's whole job is
 * to state, and a dependency edge is the honest way to say "I need that package's files"
 * instead of joining a path from the repo root and hoping the layout never moves.
 */
export const CONTRACT_PACKAGES = ["@goofs/goof-sdk", "@goofs/overlay-primitives"] as const;

const EMIT_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  jsx: ts.JsxEmit.ReactJSX,
  declaration: true,
  emitDeclarationOnly: true,
  declarationMap: false,
  removeComments: false,
};

/**
 * Every `.d.ts` reachable from a package's entry point, keyed by its path relative to that
 * package's source directory.
 *
 * Rooted at the entry rather than at a curated file list, because a list is the drift risk
 * again in smaller form: a type added to the SDK next month would be missing from the prompt
 * and nobody would notice until a model failed to use it.
 */
function emitDeclarations(packageName: string): Map<string, string> {
  const entry = require.resolve(packageName);
  const srcDir = dirname(entry);
  const emitted = new Map<string, string>();

  const host = ts.createCompilerHost(EMIT_OPTIONS, true);
  host.writeFile = (fileName, text) => {
    emitted.set(relative(srcDir, fileName), text);
  };

  const program = ts.createProgram({ rootNames: [entry], options: EMIT_OPTIONS, host });
  const result = program.emit(undefined, undefined, undefined, true);

  if (result.diagnostics.length > 0) {
    throw new Error(
      `Cannot describe ${packageName} to a model — it does not emit declarations:\n` +
        result.diagnostics
          .map((d) => `  ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`)
          .join("\n")
    );
  }
  if (emitted.size === 0) {
    throw new Error(`Emitted nothing for ${packageName}`);
  }

  return emitted;
}

/**
 * Declaration files that describe a platform-specific namespace, keyed by the `PlatformId` they
 * belong to. Rendered into the surface only when a goof picked that platform — a Twitch+YouTube
 * goof (or a no-platform one) sees only the neutral core, which is strictly better generation
 * (`docs/Platforms.md`: "fewer irrelevant primitives").
 */
const PLATFORM_FILES: Record<PlatformId, readonly string[]> = {
  twitch: ["twitch.ts", "twitch.d.ts"],
};

/**
 * Every provenance marker the SDK's doc comments may carry. See
 * `memory/provenance-markers.md` for the vocabulary and the rule that absence is the lowest
 * class.
 *
 * Declared as data rather than parsed out of a pattern so that the set is greppable and
 * `provenance.test.ts` can assert the prompt carries none of them without duplicating a regex.
 */
export const PROVENANCE_MARKERS = [
  "measured:",
  "observed:",
  "inferred:",
  "decided:",
] as const;

/**
 * Strip provenance markers out of declaration text on its way into a prompt.
 *
 * A marker is review apparatus for Arthur, not contract text for a goof author. Left in, it
 * costs tokens on every round and — worse — puts `Arthur decided this` into generated bundles,
 * which is a name and a governance fact leaking into a stream overlay nobody asked for.
 *
 * Line-leading only, and only at the start of a doc-comment line. A marker mid-sentence in prose
 * is a word, not a label; requiring it to lead its own line is what makes stripping safe
 * without a parser. `measured:` needs the same treatment as the rest: its evidence pointer is
 * a repo path, which is exactly the thing not to hand a model.
 *
 * Note this runs on the *emitted declaration text*, after TypeScript has preserved comments —
 * the same text `removeComments: false` deliberately keeps.
 */
export function stripMarkers(declarationText: string): string {
  let out = declarationText;
  for (const marker of PROVENANCE_MARKERS) {
    // The sigils that can lead a comment line: `  * `, `// `, `  // `, and the `/** ` that
    // opens a doc comment. The group keeps them, so the line stays a comment after stripping.
    out = out.replace(
      new RegExp(`^([ \\t]*(?:/\\*+|\\*+|//))[ \\t]*${marker}[ \\t]*`, "gm"),
      "$1 "
    );
  }
  return out;
}

function renderPackage(packageName: string, skip: ReadonlySet<string>): string {
  const emitted = emitDeclarations(packageName);
  // Sorted, so the same tree always produces byte-identical prompt text. Prompt caching and
  // any future comparison between two generation runs both depend on it.
  return [...emitted.keys()]
    .filter((path) => !skip.has(path))
    .sort()
    .map((path) => `// ===== ${packageName}/${path} =====\n${stripMarkers(emitted.get(path)!).trim()}`)
    .join("\n\n");
}

const cachedByPlatforms = new Map<string, string>();

/**
 * The platform surface a goof is written against, as TypeScript declarations — the neutral
 * core always, plus the namespace for each platform this goof picked.
 *
 * Memoized per platform set: it costs a compiler program per package and cannot change while
 * the process is alive.
 */
export function contractSurface(opts: { platforms?: readonly PlatformId[] } = {}): string {
  const platforms = [...(opts.platforms ?? [])].sort();
  const key = platforms.join(",");
  let cached = cachedByPlatforms.get(key);
  if (cached === undefined) {
    const skip = new Set<string>();
    for (const [platform, files] of Object.entries(PLATFORM_FILES)) {
      if (!platforms.includes(platform as PlatformId)) {
        for (const file of files) skip.add(file);
      }
    }
    cached = CONTRACT_PACKAGES.map((pkg) => renderPackage(pkg, skip)).join("\n\n");
    cachedByPlatforms.set(key, cached);
  }
  return cached;
}

/**
 * The member names declared on `GoofContext`, read out of the SDK's own source.
 *
 * Triage needs to know what the platform can actually do, and the union in `capabilities.ts`
 * does not answer that: the reserved `twitch:*` tokens are in the union with no namespace
 * behind them. A hand-kept second list would be wrong the week after a capability lands, and it
 * fails in the direction that costs most — refusing goofs we can now build, silently, with no
 * test able to tell because both lists were written by the same hand on the same day.
 *
 * So this reads the interface. It is the same derivation the prompt already runs on, one
 * question narrower.
 */
function declaredMembers(packageName: string, typeName: string): Set<string> {
  const entry = require.resolve(packageName);
  const program = ts.createProgram({ rootNames: [entry], options: EMIT_OPTIONS });
  const names = new Set<string>();

  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    ts.forEachChild(file, (node) => {
      if (ts.isInterfaceDeclaration(node) && node.name.text === typeName) {
        for (const member of node.members) {
          if (member.name && ts.isIdentifier(member.name)) names.add(member.name.text);
        }
      }
      // A union of string literals — `ControlKind` — read as the set of its members.
      if (
        ts.isTypeAliasDeclaration(node) &&
        node.name.text === typeName &&
        ts.isUnionTypeNode(node.type)
      ) {
        for (const member of node.type.types) {
          if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) {
            names.add(member.literal.text);
          }
        }
      }
    });
  }

  if (names.size === 0) {
    throw new Error(`Cannot read ${typeName} out of ${packageName} — it declared nothing.`);
  }
  return names;
}

const cachedCapabilities = new Map<string, GoofCapability[]>();

/**
 * The capabilities that have something behind them, for the platform(s) a goof picked — as
 * opposed to the ones that have a name.
 *
 * `chat:read` and `chat:send` both resolve to the `chat` namespace, which is the right
 * granularity for this question: triage asks whether the platform can reach chat at all, and
 * the read/write split is a declaration a bundle makes about itself, not a thing that can be
 * missing.
 *
 * The `twitch:*` tokens need one notch finer: they all live under `goof.twitch`, so mapping on
 * `split(":")[0]` would read a reserved `twitch:polls` as implemented the moment the namespace
 * exists. Instead the check reads one level deeper — `twitch:viewers` is implemented iff
 * `TwitchContext` declares a `viewers` member — and only for a goof that actually picked Twitch.
 */
export function implementedCapabilities(
  platforms: readonly PlatformId[] = []
): GoofCapability[] {
  const key = [...platforms].sort().join(",");
  let cached = cachedCapabilities.get(key);
  if (cached === undefined) {
    const members = declaredMembers("@goofs/goof-sdk", "GoofContext");
    const twitchMembers = members.has("twitch")
      ? declaredMembers("@goofs/goof-sdk", "TwitchContext")
      : new Set<string>();

    cached = IMPLEMENTED_CAPABILITIES.filter((capability) => {
      if (capability.startsWith("twitch:")) {
        if (!platforms.includes("twitch")) return false;
        const sub = capability.slice("twitch:".length);
        return (
          twitchMembers.has(sub) || (sub === "events" && twitchMembers.has("stream"))
        );
      }
      return members.has(capability.split(":")[0]);
    });
    cachedCapabilities.set(key, cached);
  }
  return cached;
}

/** Human-readable label per platform, for the one prompt line that states the pick. */
const PLATFORM_LABELS: Record<PlatformId, string> = {
  twitch: "Twitch",
};

/**
 * The `GoofTestCase` and friends surface, declared in `packages/goof-sdk/src/testing.ts`,
 * emitted as a single `.d.ts` block.
 *
 * Used by the tests call shapes (`tests`, `reviseTests`) only. Generation and repair rounds
 * do not see it: a round cannot edit the test file and has no business learning the test
 * API in detail, and the test surface is ~2k tokens that nothing else uses.
 *
 * Memoized per process. Same reasoning as `contractSurface`: it costs a compiler program
 * and cannot change while the process is alive.
 */
let cachedTestingSurface: string | undefined;
export function testingSurface(): string {
  if (cachedTestingSurface === undefined) {
    const emitted = emitDeclarations("@goofs/goof-sdk");
    const source = emitted.get("testing.d.ts");
    if (!source) {
      throw new Error(
        "Cannot describe the testing surface — @goofs/goof-sdk no longer emits testing.d.ts."
      );
    }
    cachedTestingSurface = stripMarkers(source).trim();
  }
  return cachedTestingSurface;
}

/**
 * The sentence a prompt uses to state which platform the goof targets, so triage and drafting
 * reason about the picked platform's surface — "reacts to a raid" is buildable for a Twitch
 * goof and out of reach for one that picked nothing.
 */
export function describePlatforms(platforms: readonly PlatformId[]): string {
  if (platforms.length === 0) {
    return "This goof targets no specific streaming platform — only the neutral core (chat, its own state, controls, voice, and the language model) is available.";
  }
  const names = platforms.map((p) => PLATFORM_LABELS[p]).join(" and ");
  return `This goof targets ${names}. ${names}-specific reach (viewer count, stream lifecycle, raids, follows, subs, cheers) is available; anything specific to another platform is not.`;
}

let cachedControlKinds: string[] | undefined;

/**
 * Every `ControlKind` the panel can render.
 *
 * Triage's use for this is narrower than it looks: it is how the platform's file-and-sound
 * reach stays stated without a hand-written sentence. When the `audio` kind landed, *"play my
 * airhorn"* went from an honest no to a buildable slot here with no prompt edit — which is the
 * whole reason this is derived rather than recited. What is still missing (a clip that fires
 * on a *stream event* rather than a press) stays missing because no capability says otherwise.
 */
export function controlKinds(): string[] {
  cachedControlKinds ??= [...declaredMembers("@goofs/goof-sdk", "ControlKind")].sort();
  return cachedControlKinds;
}

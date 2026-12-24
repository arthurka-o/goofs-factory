import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { sdkSurface } from "./sdkSurface.ts"
import { walkSchema } from "../src/bounded.ts"
import { httpEndpoints } from "../src/http.ts"
import {
  STATE_KEYWORDS, STATE_TYPES, MAX_SCHEMA_PROPERTIES, MAX_SCHEMA_DEPTH, MAX_ENUM_ITEMS, CONTROL_KINDS, MAX_CONTROLS, MAX_CONTROL_OPTIONS,
  MAX_CONTROL_ID_LENGTH, CONTROL_ID_INITIAL, CONTROL_ID_CONTINUATION,
  COMPONENT_CATALOG,
  HOST_ACTIONS,
  HOST_BINDINGS,
  PANEL_NODE_KINDS,
  PANEL_NODE_SPECS,
} from "../src/metadata.ts"
import { contractFamilies, contractRegistry } from "../src/registry.ts"
import {
  emitFamilyJsonSchema,
  emitOpenApi,
  emitRust,
  emitRustModules,
  emitTypeScript,
  validateJsonSchema,
  RUST_MODULE_NAMES,
  type ContractModel,
} from "./emit.ts"
import {
  emitMetadataRust,
  emitMetadataTypeScript,
  emitPanelPrompt,
  emitViewPrompt,
} from "./emitMetadata.ts"
import { buildIr, referencesOf, type IR } from "./ir.ts"

interface AstNodeLike {
  readonly annotations?: { readonly identifier?: string }
}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const astOf = (schema: unknown): AstNodeLike =>
  (schema as { readonly ast: AstNodeLike }).ast

function fail(message: string): never {
  throw new Error(message)
}

const sha256 = (content: string): string =>
  createHash("sha256").update(Buffer.from(content, "utf8")).digest("hex")

const assertUniqueNames = (): void => {
  const seen = new Set<string>()
  for (const entry of contractRegistry) {
    if (seen.has(entry.name)) {
      fail("duplicate contract name " + entry.name)
    }
    seen.add(entry.name)
  }
}

const assertIdentifiers = (names: ReadonlySet<string>): void => {
  for (const entry of contractRegistry) {
    const identifier = astOf(entry.schema).annotations?.identifier
    if (identifier !== entry.name) {
      fail(
        "contract " +
          entry.name +
          " carries the identifier " +
          String(identifier) +
          ", every registry entry must match its schema",
      )
    }
  }
  for (const entry of contractRegistry) {
    const found = new Set<string>()
    walkSchema(entry.schema, (node) => {
      if (node.identifier !== undefined) {
        found.add(node.identifier)
      }
    })
    for (const identifier of found) {
      if (!names.has(identifier)) {
        fail("schema " + identifier + " is used but not registered")
      }
    }
  }
}

const buildModels = (names: ReadonlySet<string>): ReadonlyArray<ContractModel> => {
  const models: Array<ContractModel> = []
  for (const entry of contractRegistry) {
    const ir = buildIr((entry.schema as unknown as { readonly ast: never }).ast as never, names, entry.name)
    models.push({ name: entry.name, family: entry.family, ir })
  }
  return models
}

const closureOf = (
  models: ReadonlyArray<ContractModel>,
  family: string,
): ReadonlyArray<ContractModel> => {
  const byName = new Map(models.map((model) => [model.name, model]))
  const needed = new Set<string>()
  const queue = models.filter((model) => model.family === family).map((model) => model.name)
  while (queue.length > 0) {
    const name = queue.pop()!
    if (needed.has(name)) {
      continue
    }
    const model = byName.get(name)
    if (model === undefined) {
      fail("unknown reference " + name)
    }
    needed.add(name)
    for (const reference of referencesOf(model.ir)) {
      if (!needed.has(reference)) {
        queue.push(reference)
      }
    }
  }
  return [...needed]
    .sort()
    .map((name) => byName.get(name)!)
}

const recursiveOf = (models: ReadonlyArray<ContractModel>): ReadonlySet<string> => {
  const recursive = new Set<string>()
  for (const model of models) {
    if (referencesOf(model.ir).has(model.name)) {
      recursive.add(model.name)
    }
  }
  return recursive
}

const foreignImports = (
  models: ReadonlyArray<ContractModel>,
  family: string,
  recursive: ReadonlySet<string>,
): ReadonlyArray<{ module: string; names: ReadonlyArray<string> }> => {
  const byName = new Map(models.map((model) => [model.name, model]))
  const foreign = new Map<string, Set<string>>()
  for (const model of models) {
    if (model.family !== family) {
      continue
    }
    for (const reference of referencesOf(model.ir)) {
      const target = byName.get(reference)
      if (target === undefined || target.family === family || recursive.has(reference)) {
        continue
      }
      const module = RUST_MODULE_NAMES[target.family] ?? target.family.toLowerCase()
      const bucket = foreign.get(module) ?? new Set<string>()
      bucket.add(reference)
      foreign.set(module, bucket)
    }
  }
  return [...foreign.entries()]
    .sort((left, right) => (left[0] < right[0] ? -1 : 1))
    .map(([module, names]) => ({ module, names: [...names].sort() }))
}

const stableJson = (value: unknown): string => JSON.stringify(value, null, 2) + "\n"

/** Formats emitted Rust with pinned rustfmt so checked-in files pass `cargo fmt --check`. */
const rustfmt = (source: string): string => {
  const result = spawnSync("rustfmt", ["--edition", "2024", "--emit", "stdout"], {
    input: source,
    encoding: "utf8",
  })
  if (result.error !== undefined) {
    fail("rustfmt is required to format the generated Rust: " + result.error.message)
  }
  if (result.status !== 0) {
    fail("rustfmt failed: " + String(result.stderr))
  }
  return result.stdout
}

const buildArtifacts = (): Map<string, string> => {
  const names = new Set(contractRegistry.map((entry) => entry.name))
  assertUniqueNames()
  assertIdentifiers(names)
  const models = buildModels(names)

  for (const model of models) {
    if (!contractFamilies.includes(model.family as never)) {
      fail("contract " + model.name + " has an unknown family " + model.family)
    }
  }

  const artifacts = new Map<string, string>()
  for (const family of contractFamilies) {
    const closure = closureOf(models, family)
    const document = emitFamilyJsonSchema(family, closure)
    validateJsonSchema(JSON.parse(document) as never, family)
    artifacts.set("generated/json-schema/" + family + ".schema.json", document)
  }

  const typescript = emitTypeScript(models)
  artifacts.set("generated/ts/index.ts", typescript)

  const openapi = emitOpenApi(models, httpEndpoints)
  const openapiDocument = JSON.parse(openapi) as {
    components: { schemas: Record<string, unknown> }
  }
  for (const [name, schema] of Object.entries(openapiDocument.components.schemas)) {
    validateJsonSchema(schema as never, "openapi.components.schemas." + name)
  }
  artifacts.set("generated/openapi/openapi.json", openapi)

  const recursive = recursiveOf(models)
  for (const family of contractFamilies) {
    const familyModels = models.filter((model) => model.family === family)
    const rust = emitRust(family, familyModels, recursive, foreignImports(models, family, recursive), models)
    artifacts.set(
      "rust/src/generated/" + (RUST_MODULE_NAMES[family] ?? family.toLowerCase()) + ".rs",
      rustfmt(rust),
    )
  }
  artifacts.set("rust/src/generated/mod.rs", rustfmt(emitRustModules([...contractFamilies])))
  const metadata = emitMetadataTypeScript(
    HOST_BINDINGS,
    HOST_ACTIONS,
    PANEL_NODE_KINDS,
    PANEL_NODE_SPECS,
    COMPONENT_CATALOG,
  )
  artifacts.set("../goof-sdk/src/metadata.generated.ts", metadata)
  artifacts.set("../harness/src/metadata.generated.ts", metadata)
  artifacts.set(
    "rust/src/generated/metadata.rs",
    rustfmt(emitMetadataRust(HOST_BINDINGS, HOST_ACTIONS, PANEL_NODE_SPECS)),
  )
  artifacts.set("../harness/prompts/view.md", emitViewPrompt(COMPONENT_CATALOG))
  artifacts.set("../harness/prompts/panel.md", emitPanelPrompt(PANEL_NODE_KINDS))

  const sdk = (file: string) => readFileSync(join(packageRoot, "../goof-sdk/src", file + ".ts"), "utf8")
  const logic = sdk("logic")
  const header = "<!-- Generated from SDK declarations and protocol metadata. -->\n"
  const viewSources = [sdk("json"), sdk("tokens"), sdk("props"), sdk("view")]
  artifacts.set("../harness/prompts/graphics.md", [
    header + "# Building viewer graphics",
    "Import components from @goofs/overlay-primitives. Combine them with original inline SVG and CSS.",
    "The only virtual reference is read_file on @sdk/view (all component props). Batch it with the first reads. Logic and panel references are already supplied.",
    ...[...new Set(COMPONENT_CATALOG.map(c => c.category))].map(category =>
      category + ": " + COMPONENT_CATALOG.filter(c => c.category === category).map(c => c.name).join(", ")),
    "Use Drawing for vector art: nest Shape (radial x/y center, r radius, arc sweep clockwise) or ArtText (baseline or path). Example: <Shape kind=\"circle\" r={32} fill={{colors:[\"warn\",\"danger\"]}} />. Animate a wrapper independently of SVG positioning; CSS transforms replace SVG transforms on the same element.",
    "Wrap a cue in Motion for animation. Replay with trigger={state.count}, frames={[{scale:0.6},{}]} easing=\"spring\"; keep mounted with show for exits.",
    "Layer Particles inside a sized relative parent. Origin x/y in 0..1, speed px/s, bounce 0..1. Example: <Particles trigger={state.count || false} shape=\"spark\" gravity={600} trail={4} />. Changed trigger replaces the burst; false clears it.",
    sdkSurface(viewSources, ["ViewProps"]),
    "",
  ].join("\n"))
  artifacts.set("../harness/prompts/view-sdk.md", [
    header + "# Overlay component contracts",
    "Import components from @goofs/overlay-primitives and types with import type from @goofs/goof-sdk.",
    "Use each component's Props below. Required fields have no ?. Choose token keys from the referenced interfaces.",
    "The workspace contains the goof, while these declarations describe its installed dependencies.",
    "```ts",
    sdkSurface(viewSources,
      ["ViewProps", ...COMPONENT_CATALOG.map(component => component.name + "Props")]),
    "```", "",
  ].join("\n"))
  const controlIdGuidance =
    "Control ids: at most " + String(MAX_CONTROL_ID_LENGTH) +
    " characters, the first from `" + CONTROL_ID_INITIAL +
    "`, each later one from `" + CONTROL_ID_CONTINUATION + "`."
  artifacts.set("../harness/prompts/testing.md",
    header + "# Scenario and event types\n\n" + controlIdGuidance + "\n\n```ts\n" +
    sdkSurface([logic, sdk("testing")], ["Scenario"]) + "\n```\n")
  artifacts.set("../harness/prompts/surface.md", [
    header + "# Host contracts",
    "State schema keywords: " + STATE_KEYWORDS.join(", "),
    "State types: " + STATE_TYPES.join(", "),
    `Maximum depth ${MAX_SCHEMA_DEPTH}, properties ${MAX_SCHEMA_PROPERTIES}, enum entries ${MAX_ENUM_ITEMS}.`,
    `Control kinds: ${CONTROL_KINDS.join(", ")}. Maximum controls ${MAX_CONTROLS}, options ${MAX_CONTROL_OPTIONS}.`,
    controlIdGuidance,
    "Use authorId for viewer identity when present. Role badges and subscription are independent.",
    "Treat an absent subscriptionTier as unknown, even for subscribers. A first message may precede tier lookup.",
    "```ts",
    sdkSurface([logic], ["GoofContext"]),
    "```", "",
  ].join("\n"))
  const manifest: Record<string, unknown> = {
    generator: "packages/protocol/scripts/generate.ts",
    generated: true,
    files: {},
  }
  const files: Record<string, unknown> = {}
  for (const path of [...artifacts.keys()].sort()) {
    const content = artifacts.get(path)!
    files[path] = { sha256: sha256(content), bytes: Buffer.byteLength(content, "utf8") }
  }
  manifest.files = files
  artifacts.set("generated/manifest.json", stableJson(manifest))
  return artifacts
}

const listFiles = (root: string): ReadonlyArray<string> => {
  if (!existsSync(root)) {
    return []
  }
  const out: Array<string> = []
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name)
      if (statSync(path).isDirectory()) {
        walk(path)
      } else {
        out.push(relative(root, path).replaceAll("\\", "/"))
      }
    }
  }
  walk(root)
  return out
}

const main = (): void => {
  const args = process.argv.slice(2)
  const check = args.includes("--check")
  const json = args.includes("--json")
  const artifacts = buildArtifacts()

  if (check) {
    let stale = 0
    let missing = 0
    const extra: Array<string> = []
    const records: Array<Record<string, string>> = []
    for (const [path, content] of artifacts) {
      const target = resolve(packageRoot, path)
      if (!existsSync(target)) {
        missing += 1
        records.push({ code: "missing", path, expected: sha256(content) })
        continue
      }
      const current = readFileSync(target, "utf8")
      if (current !== content) {
        stale += 1
        records.push({ code: "stale", path, expected: sha256(content) })
      }
    }
    const generatedRoots = [resolve(packageRoot, "generated"), resolve(packageRoot, "rust/src/generated")]
    for (const root of generatedRoots) {
      for (const relativePath of listFiles(root)) {
        const absolute = resolve(root, relativePath)
        const relativeToPackage = relative(packageRoot, absolute).replaceAll("\\", "/")
        if (!artifacts.has(relativeToPackage)) {
          extra.push(relativeToPackage)
        }
      }
    }
    if (json) {
      console.log(JSON.stringify({ stale, missing, extra: extra.sort(), records }, null, 2))
    } else {
      console.log(
        "generate --check: " +
          String(stale) +
          " stale, " +
          String(missing) +
          " missing, " +
          String(extra.length) +
          " extra",
      )
      for (const record of records) {
        console.log(record.code + " " + record.path)
      }
      for (const path of extra.sort()) {
        console.log("extra " + path)
      }
    }
    if (stale > 0 || missing > 0 || extra.length > 0) {
      process.exit(1)
    }
    return
  }

  for (const [path, content] of artifacts) {
    const target = resolve(packageRoot, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, "utf8")
  }
  console.log("generate: " + String(artifacts.size) + " files written")
}

main()

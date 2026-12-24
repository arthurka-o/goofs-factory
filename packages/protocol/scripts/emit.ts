import type { HttpEndpoint } from "../src/http.ts"
import type { IR, IRField, IRVariant } from "./ir.ts"

export interface ContractModel {
  readonly name: string
  readonly family: string
  readonly ir: IR
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** JSON Schema of one contract node. */
export const jsonSchemaOf = (ir: IR, refPrefix = "#/$defs/"): Json => {
  switch (ir.kind) {
    case "string": {
      const out: Record<string, Json> = { type: "string", maxLength: ir.maxLength }
      if (ir.minLength > 0) {
        out.minLength = ir.minLength
      }
      return out
    }
    case "number": {
      const out: Record<string, Json> = { type: ir.integer ? "integer" : "number" }
      if (ir.exclusiveMinimum) {
        out.exclusiveMinimum = ir.minimum
      } else {
        out.minimum = ir.minimum
      }
      if (ir.exclusiveMaximum) {
        out.exclusiveMaximum = ir.maximum
      } else {
        out.maximum = ir.maximum
      }
      return out
    }
    case "boolean":
      return { type: "boolean" }
    case "null":
      return { type: "null" }
    case "literal":
      if (typeof ir.value === "string") {
        return { type: "string", const: ir.value }
      }
      if (typeof ir.value === "number") {
        return { type: "number", const: ir.value }
      }
      return { type: "boolean", const: ir.value }
    case "enum":
      return {
        type: typeof ir.values[0] === "number" ? "number" : "string",
        enum: [...ir.values],
      }
    case "array": {
      const out: Record<string, Json> = {
        type: "array",
        items: jsonSchemaOf(ir.items, refPrefix),
        maxItems: ir.maxItems,
      }
      if (ir.minItems > 0) {
        out.minItems = ir.minItems
      }
      return out
    }
    case "record": {
      const out: Record<string, Json> = {
        type: "object",
        propertyNames: jsonSchemaOf(ir.key, refPrefix),
        additionalProperties: jsonSchemaOf(ir.value, refPrefix),
        maxProperties: ir.maxProperties,
      }
      if (ir.minProperties > 0) {
        out.minProperties = ir.minProperties
      }
      return out
    }
    case "object": {
      const properties: Record<string, Json> = {}
      const required: Json[] = []
      for (const field of ir.fields) {
        properties[field.name] = jsonSchemaOf(field.schema, refPrefix)
        if (!field.optional) {
          required.push(field.name)
        }
      }
      return {
        type: "object",
        properties,
        required,
        additionalProperties: false,
        maxProperties: ir.maxProperties,
      }
    }
    case "union":
      return { anyOf: ir.members.map((member) => jsonSchemaOf(member, refPrefix)) }
    case "tagged":
      return { anyOf: ir.variants.map((variant) => taggedSchemaOf(variant, refPrefix)) }
    case "ref":
      return { $ref: refPrefix + ir.name }
  }
}

const taggedSchemaOf = (variant: IRVariant, refPrefix: string): Json => {
  const properties: Record<string, Json> = {
    _tag: { type: "string", const: variant.tag },
  }
  const required: Json[] = ["_tag"]
  for (const field of variant.fields) {
    properties[field.name] = jsonSchemaOf(field.schema, refPrefix)
    if (!field.optional) {
      required.push(field.name)
    }
  }
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
    maxProperties: variant.fields.length + 1,
  }
}

const stableJson = (value: Json): string => JSON.stringify(value, null, 2) + "\n"

/** One JSON Schema document per contract family. */
export const emitFamilyJsonSchema = (
  family: string,
  models: ReadonlyArray<ContractModel>,
): string => {
  const defs: Record<string, Json> = {}
  for (const model of models) {
    defs[model.name] = jsonSchemaOf(model.ir)
  }
  const ordered: Record<string, Json> = {}
  for (const key of Object.keys(defs).sort()) {
    ordered[key] = defs[key]!
  }
  const document: Record<string, Json> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://goofs.factory/schemas/" + family + ".schema.json",
    title: family,
    description: "Goofs Factory " + family + " contracts.",
    "x-goofs-family": family,
    "x-goofs-generated": true,
    $defs: ordered,
  }
  return stableJson(document)
}

/** Every JSON Schema keyword the protocol allows. */
const ALLOWED_KEYWORDS: ReadonlySet<string> = new Set([
  "$schema",
  "$id",
  "$ref",
  "$defs",
  "title",
  "description",
  "type",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "items",
  "minItems",
  "maxItems",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minProperties",
  "maxProperties",
  "enum",
  "const",
  "anyOf",
  "oneOf",
])

/** Rejects unknown or unbounded JSON Schema keywords. */
export const validateJsonSchema = (value: Json, path: string): void => {
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateJsonSchema(item, path + "[" + index + "]"))
    return
  }
  if (!isPlainObject(value)) {
    return
  }
  for (const [key, child] of Object.entries(value)) {
    if (key.startsWith("x-")) {
      continue
    }
    if (key === "$defs" || key === "properties" || key === "patternProperties") {
      if (isPlainObject(child)) {
        for (const [name, schema] of Object.entries(child)) {
          validateJsonSchema(schema, path + "." + key + "." + name)
        }
      }
      continue
    }
    if (!ALLOWED_KEYWORDS.has(key)) {
      throw new Error(path + ": unsupported JSON Schema keyword " + key)
    }
    if (key === "$ref") {
      const reference = String(child)
      if (!reference.startsWith("#/")) {
        throw new Error(path + ": external reference " + reference + " is not allowed")
      }
      continue
    }
    validateJsonSchema(child, path + "." + key)
  }
}
const tsTypeOf = (ir: IR): string => {
  switch (ir.kind) {
    case "string":
      return "string"
    case "number":
      return "number"
    case "boolean":
      return "boolean"
    case "null":
      return "null"
    case "literal":
      return JSON.stringify(ir.value)
    case "enum":
      return ir.values.map((value) => JSON.stringify(value)).join(" | ")
    case "array":
      return "Array<" + tsTypeOf(ir.items) + ">"
    case "record":
      return "{ readonly [key: string]: " + tsTypeOf(ir.value) + " }"
    case "object":
      return ir.fields
        .map(
          (field) =>
            "  readonly " + field.name + (field.optional ? "?" : "") + ": " + tsTypeOf(field.schema),
        )
        .join("\n")
    case "union":
      return ir.members.map((member) => tsTypeOf(member)).join(" | ")
    case "tagged":
      return ir.variants
        .map((variant) => {
          const fields = variant.fields
            .map(
              (field) =>
                "  readonly " + field.name + (field.optional ? "?" : "") + ": " + tsTypeOf(field.schema),
            )
            .join("\n")
          return "{ readonly _tag: " + JSON.stringify(variant.tag) + "\n" + fields + " }"
        })
        .join(" | ")
    case "ref":
      return ir.name
  }
}

const tsDeclaration = (model: ContractModel): string => {
  const body = tsTypeOf(model.ir)
  if (model.ir.kind === "object") {
    return "export interface " + model.name + " {\n" + body + "\n}\n"
  }
  return "export type " + model.name + " = " + body + "\n"
}

const descriptorOf = (ir: IR): string => {
  switch (ir.kind) {
    case "string":
      return '{ kind: "string", minLength: ' + ir.minLength + ", maxLength: " + ir.maxLength + " }"
    case "number":
      return (
        '{ kind: "number", minimum: ' +
        ir.minimum +
        ", maximum: " +
        ir.maximum +
        ", integer: " +
        String(ir.integer) +
        ", exclusiveMinimum: " +
        String(ir.exclusiveMinimum) +
        ", exclusiveMaximum: " +
        String(ir.exclusiveMaximum) +
        " }"
      )
    case "boolean":
      return '{ kind: "boolean" }'
    case "null":
      return '{ kind: "null" }'
    case "literal":
      return '{ kind: "literal", value: ' + JSON.stringify(ir.value) + " }"
    case "enum":
      return '{ kind: "enum", values: ' + JSON.stringify([...ir.values]) + " }"
    case "array":
      return (
        '{ kind: "array", items: ' +
        descriptorOf(ir.items) +
        ", minItems: " +
        ir.minItems +
        ", maxItems: " +
        ir.maxItems +
        " }"
      )
    case "record":
      return (
        '{ kind: "record", key: ' +
        descriptorOf(ir.key) +
        ", value: " +
        descriptorOf(ir.value) +
        ", maxProperties: " +
        ir.maxProperties +
        " }"
      )
    case "object":
      return (
        '{ kind: "object", fields: [' +
        ir.fields.map((field) => descriptorField(field)).join(", ") +
        "], maxProperties: " +
        ir.maxProperties +
        " }"
      )
    case "union":
      return '{ kind: "union", members: [' + ir.members.map((member) => descriptorOf(member)).join(", ") + "] }"
    case "tagged":
      return (
        '{ kind: "tagged", variants: [' +
        ir.variants
          .map(
            (variant) =>
              "{ tag: " +
              JSON.stringify(variant.tag) +
              ", fields: [" +
              variant.fields.map((field) => descriptorField(field)).join(", ") +
              "] }",
          )
          .join(", ") +
        "] }"
      )
    case "ref":
      return '{ kind: "ref", name: ' + JSON.stringify(ir.name) + " }"
  }
}

const descriptorField = (field: IRField): string =>
  "{ name: " +
  JSON.stringify(field.name) +
  ", schema: " +
  descriptorOf(field.schema) +
  ", optional: " +
  String(field.optional) +
  " }"

const TS_RUNTIME = [
  "export interface ContractIssue {",
  "  readonly tag: string",
  "  readonly path: string",
  "  readonly message: string",
  "}",
  "",
  "export type SchemaDescriptor =",
  '  | { readonly kind: "string"; readonly minLength: number; readonly maxLength: number }',
  "  | {",
  '      readonly kind: "number"',
  "      readonly minimum: number",
  "      readonly maximum: number",
  "      readonly integer: boolean",
  "      readonly exclusiveMinimum: boolean",
  "      readonly exclusiveMaximum: boolean",
  "    }",
  '  | { readonly kind: "boolean" }',
  '  | { readonly kind: "null" }',
  '  | { readonly kind: "literal"; readonly value: string | number | boolean }',
  '  | { readonly kind: "enum"; readonly values: ReadonlyArray<string | number> }',
  "  | {",
  '      readonly kind: "array"',
  "      readonly items: SchemaDescriptor",
  "      readonly minItems: number",
  "      readonly maxItems: number",
  "    }",
  "  | {",
  '      readonly kind: "record"',
  "      readonly key: SchemaDescriptor",
  "      readonly value: SchemaDescriptor",
  "      readonly maxProperties: number",
  "    }",
  "  | {",
  '      readonly kind: "object"',
  "      readonly fields: ReadonlyArray<SchemaFieldDescriptor>",
  "      readonly maxProperties: number",
  "    }",
  '  | { readonly kind: "union"; readonly members: ReadonlyArray<SchemaDescriptor> }',
  '  | { readonly kind: "tagged"; readonly variants: ReadonlyArray<SchemaVariantDescriptor> }',
  '  | { readonly kind: "ref"; readonly name: string }',
  "",
  "export interface SchemaFieldDescriptor {",
  "  readonly name: string",
  "  readonly schema: SchemaDescriptor",
  "  readonly optional: boolean",
  "}",
  "",
  "export interface SchemaVariantDescriptor {",
  "  readonly tag: string",
  "  readonly fields: ReadonlyArray<SchemaFieldDescriptor>",
  "}",
  "",
  "const MAX_DEPTH = 16",
  "",
  "const isPlainObject = (value: unknown): value is Record<string, unknown> =>",
  '  typeof value === "object" && value !== null && !Array.isArray(value)',
  "",
  'const joinPath = (path: string, key: string): string => (path === "" ? key : path + "." + key)',
  "",
  "const walkFields = (",
  "  fields: ReadonlyArray<SchemaFieldDescriptor>,",
  "  value: Record<string, unknown>,",
  "  path: string,",
  "  depth: number,",
  "  issues: Array<ContractIssue>,",
  "): void => {",
  "  const known = new Set(fields.map((field) => field.name))",
  "  for (const key of Object.keys(value)) {",
  "    if (!known.has(key)) {",
  '      issues.push({ tag: "unexpected_key", path: joinPath(path, key), message: "Unexpected key" })',
  "    }",
  "  }",
  "  for (const field of fields) {",
  "    const child = value[field.name]",
  "    if (child === undefined) {",
  "      if (!field.optional) {",
  '        issues.push({ tag: "missing_key", path: joinPath(path, field.name), message: "Expected a value" })',
  "      }",
  "      continue",
  "    }",
  "    walk(field.schema, child, joinPath(path, field.name), depth + 1, issues)",
  "  }",
  "}",
  "",
  "const walk = (",
  "  descriptor: SchemaDescriptor,",
  "  value: unknown,",
  "  path: string,",
  "  depth: number,",
  "  issues: Array<ContractIssue>,",
  "): void => {",
  "  if (depth > MAX_DEPTH) {",
  '    issues.push({ tag: "depth", path, message: "Maximum nesting depth exceeded" })',
  "    return",
  "  }",
  "  switch (descriptor.kind) {",
  '    case "string": {',
  '      if (typeof value !== "string") {',
  '        issues.push({ tag: "type", path, message: "Expected a string" })',
  "        return",
  "      }",
  "      if (value.length < descriptor.minLength) {",
  "        issues.push({",
  '          tag: "length",',
  "          path,",
  '          message: "Expected at least " + descriptor.minLength + " characters",',
  "        })",
  "      }",
  "      if (value.length > descriptor.maxLength) {",
  "        issues.push({",
  '          tag: "length",',
  "          path,",
  '          message: "Expected at most " + descriptor.maxLength + " characters",',
  "        })",
  "      }",
  "      return",
  "    }",
  '    case "number": {',
  '      if (typeof value !== "number" || !Number.isFinite(value)) {',
  '        issues.push({ tag: "type", path, message: "Expected a finite number" })',
  "        return",
  "      }",
  "      if (descriptor.integer && !Number.isInteger(value)) {",
  '        issues.push({ tag: "type", path, message: "Expected an integer" })',
  "      }",
  "      if (descriptor.exclusiveMinimum ? value <= descriptor.minimum : value < descriptor.minimum) {",
  "        issues.push({",
  '          tag: "range",',
  "          path,",
  '          message: "Expected a value greater than " + descriptor.minimum,',
  "        })",
  "      }",
  "      if (descriptor.exclusiveMaximum ? value >= descriptor.maximum : value > descriptor.maximum) {",
  "        issues.push({",
  '          tag: "range",',
  "          path,",
  '          message: "Expected a value less than " + descriptor.maximum,',
  "        })",
  "      }",
  "      return",
  "    }",
  '    case "boolean": {',
  '      if (typeof value !== "boolean") {',
  '        issues.push({ tag: "type", path, message: "Expected a boolean" })',
  "      }",
  "      return",
  "    }",
  '    case "null": {',
  "      if (value !== null) {",
  '        issues.push({ tag: "type", path, message: "Expected null" })',
  "      }",
  "      return",
  "    }",
  '    case "literal": {',
  "      if (value !== descriptor.value) {",
  "        issues.push({",
  '          tag: "literal",',
  "          path,",
  '          message: "Expected " + JSON.stringify(descriptor.value),',
  "        })",
  "      }",
  "      return",
  "    }",
  '    case "enum": {',
  '      if (typeof value !== "string" && typeof value !== "number") {',
  '        issues.push({ tag: "type", path, message: "Expected a literal" })',
  "        return",
  "      }",
  "      if (!descriptor.values.includes(value)) {",
  '        issues.push({ tag: "literal", path, message: "Expected one of the allowed literals" })',
  "      }",
  "      return",
  "    }",
  '    case "array": {',
  "      if (!Array.isArray(value)) {",
  '        issues.push({ tag: "type", path, message: "Expected an array" })',
  "        return",
  "      }",
  "      if (value.length < descriptor.minItems) {",
  "        issues.push({",
  '          tag: "length",',
  "          path,",
  '          message: "Expected at least " + descriptor.minItems + " items",',
  "        })",
  "      }",
  "      if (value.length > descriptor.maxItems) {",
  "        issues.push({",
  '          tag: "length",',
  "          path,",
  '          message: "Expected at most " + descriptor.maxItems + " items",',
  "        })",
  "      }",
  "      value.forEach((item, index) => {",
  '        walk(descriptor.items, item, path + "[" + index + "]", depth + 1, issues)',
  "      })",
  "      return",
  "    }",
  '    case "record": {',
  "      if (!isPlainObject(value)) {",
  '        issues.push({ tag: "type", path, message: "Expected an object" })',
  "        return",
  "      }",
  "      const keys = Object.keys(value)",
  "      if (keys.length > descriptor.maxProperties) {",
  "        issues.push({",
  '          tag: "length",',
  "          path,",
  '          message: "Expected at most " + descriptor.maxProperties + " entries",',
  "        })",
  "      }",
  "      for (const key of keys) {",
  "        walk(descriptor.key, key, joinPath(path, key), depth + 1, issues)",
  "        walk(descriptor.value, value[key], joinPath(path, key), depth + 1, issues)",
  "      }",
  "      return",
  "    }",
  '    case "object": {',
  "      if (!isPlainObject(value)) {",
  '        issues.push({ tag: "type", path, message: "Expected an object" })',
  "        return",
  "      }",
  "      if (Object.keys(value).length > descriptor.maxProperties) {",
  "        issues.push({",
  '          tag: "length",',
  "          path,",
  '          message: "Expected at most " + descriptor.maxProperties + " properties",',
  "        })",
  "      }",
  "      walkFields(descriptor.fields, value, path, depth, issues)",
  "      return",
  "    }",
  '    case "union": {',
  "      for (const member of descriptor.members) {",
  "        const before = issues.length",
  "        walk(member, value, path, depth + 1, issues)",
  "        if (issues.length === before) {",
  "          return",
  "        }",
  "        issues.length = before",
  "      }",
  "      issues.push({",
  '        tag: "union",',
  "        path,",
  '        message: "Expected one of " + descriptor.members.length + " members",',
  "      })",
  "      return",
  "    }",
  '    case "tagged": {',
  "      if (!isPlainObject(value)) {",
  '        issues.push({ tag: "type", path, message: "Expected an object" })',
  "        return",
  "      }",
  '      const tag = value["_tag"]',
  "      const variant = descriptor.variants.find((candidate) => candidate.tag === tag)",
  "      if (variant === undefined) {",
  '        issues.push({ tag: "tag", path, message: "Expected a known tag" })',
  "        return",
  "      }",
  "      walkFields(variant.fields, value, path, depth, issues)",
  "      return",
  "    }",
  '    case "ref": {',
  "      const target = schemas[descriptor.name]",
  "      if (target === undefined) {",
  '        issues.push({ tag: "unknown_schema", path, message: "Unknown schema " + descriptor.name })',
  "        return",
  "      }",
  "      walk(target, value, path, depth + 1, issues)",
  "      return",
  "    }",
  "  }",
  "}",
  "",
  "/** Validates an untrusted value against a named contract. */",
  "export const validate = (name: string, input: unknown): ReadonlyArray<ContractIssue> => {",
  "  const descriptor = schemas[name]",
  "  if (descriptor === undefined) {",
  '    return [{ tag: "unknown_schema", path: "", message: "Unknown schema " + name }]',
  "  }",
  "  const issues: Array<ContractIssue> = []",
  '  walk(descriptor, input, "", 0, issues)',
  "  return issues",
  "}",
  "",
  "/** Decodes an untrusted value against a named contract. */",
  "export const decode = <T>(",
  "  name: string,",
  "  input: unknown,",
  "):",
  "  | { readonly ok: true; readonly value: T }",
  "  | { readonly ok: false; readonly issues: ReadonlyArray<ContractIssue> } => {",
  '  const issues = validate(name, input)',
  "  if (issues.length === 0) {",
  "    return { ok: true, value: input as T }",
  "  }",
  "  return { ok: false, issues }",
  "}",
].join("\n")

export const emitTypeScriptDeclarations = (models: ReadonlyArray<ContractModel>): string => {
  const parts: Array<string> = []
  parts.push("// @generated by packages/protocol/scripts/generate.ts - DO NOT EDIT")
  parts.push("")
  for (const model of models) {
    parts.push(tsDeclaration(model).trimEnd())
    parts.push("")
  }
  return parts.join("\n")
}

/** The generated TypeScript contract file. */
export const emitTypeScript = (models: ReadonlyArray<ContractModel>): string => {
  const parts = [emitTypeScriptDeclarations(models)]
  parts.push(TS_RUNTIME)
  parts.push("")
  parts.push("/** Every contract of the protocol, keyed by its identifier. */")
  parts.push("export const schemas: Readonly<Record<string, SchemaDescriptor>> = {")
  for (const model of models) {
    parts.push("  " + JSON.stringify(model.name) + ": " + descriptorOf(model.ir) + ",")
  }
  parts.push("}")
  parts.push("")
  return parts.join("\n")
}
const RUST_KEYWORDS: ReadonlySet<string> = new Set([
  "as",
  "break",
  "const",
  "continue",
  "crate",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "self",
  "static",
  "struct",
  "super",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
  "async",
  "await",
  "dyn",
  "abstract",
  "become",
  "box",
  "do",
  "final",
  "macro",
  "override",
  "priv",
  "typeof",
  "unsized",
  "virtual",
  "yield",
  "try",
])

const floatLiteral = (value: number): string =>
  Number.isInteger(value) ? value.toFixed(1) : String(value)

const rustFieldName = (name: string): string => {
  const snake = name
    .replace(/[^A-Za-z0-9_]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
  return RUST_KEYWORDS.has(snake) ? "r#" + snake : snake
}

const camelCase = (name: string): string =>
  name
    .replace(/^r#/, "")
    .split("_")
    .filter((part) => part.length > 0)
    .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("")

const serdeRename = (name: string): string | undefined => {
  const field = rustFieldName(name)
  return camelCase(field) === name ? undefined : name
}

const pascalCase = (value: string): string => {
  const parts = value.split(/[^A-Za-z0-9]+/).filter((part) => part.length > 0)
  const joined = parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("")
  if (joined.length === 0) {
    return "Value"
  }
  return /^[0-9]/.test(joined) ? "V" + joined : joined
}

interface RustContext {
  readonly recursive: ReadonlySet<string>
  readonly enums: ReadonlySet<string>
  readonly models: ReadonlyMap<string, IR>
  readonly queue: Array<{ name: string; ir: IR }>
  readonly defined: Set<string>
}

const rustTypeOf = (ir: IR, context: RustContext, hint: string): string => {
  switch (ir.kind) {
    case "string":
      return "String"
    case "number":
      return ir.integer ? "i64" : "f64"
    case "boolean":
      return "bool"
    case "null":
      return "()"
    case "literal":
      if (typeof ir.value === "string") {
        return "String"
      }
      if (typeof ir.value === "number") {
        return "i64"
      }
      return "bool"
    case "enum":
    case "object":
    case "tagged":
    case "union": {
      const base = pascalCase(hint)
      let candidate = base
      let counter = 1
      while (context.defined.has(candidate)) {
        candidate = base + String(counter)
        counter += 1
      }
      context.defined.add(candidate)
      context.queue.push({ name: candidate, ir })
      return candidate
    }
    case "array":
      return "Vec<" + rustTypeOf(ir.items, context, hint + "Item") + ">"
    case "record":
      return "std::collections::BTreeMap<String, " + rustTypeOf(ir.value, context, hint + "Value") + ">"
    case "ref":
      return context.recursive.has(ir.name) ? "serde_json::Value" : ir.name
  }
}

const rustItemValidation = (
  ir: IR,
  context: RustContext,
  access: string,
  path: string,
  indent: string,
  isReference: boolean,
): Array<string> => {
  const value = isReference ? access : "&" + access
  switch (ir.kind) {
    case "string":
      return [
        indent +
          "check_string(" +
          value +
          ", " +
          JSON.stringify(path) +
          ", " +
          ir.minLength +
          ", " +
          ir.maxLength +
          ")?;",
      ]
    case "number":
      return ir.integer
        ? [
            indent +
              "check_integer(" +
              value +
              ", " +
              JSON.stringify(path) +
              ", " +
              ir.minimum +
              ", " +
              ir.maximum +
              ")?;",
          ]
        : [
            indent +
              "check_number(" +
              value +
              ", " +
              JSON.stringify(path) +
              ", " +
              floatLiteral(ir.minimum) +
              ", " +
              floatLiteral(ir.maximum) +
              ")?;",
          ]
    case "boolean":
    case "null":
      return []
    case "literal":
      if (typeof ir.value === "string") {
        return [
          indent +
            "check_literal(" +
            value +
            ", " +
            JSON.stringify(path) +
            ", " +
            JSON.stringify(ir.value) +
            ")?;",
        ]
      }
      if (typeof ir.value === "number") {
        return [
          indent +
            "check_literal_integer(" +
            value +
            ", " +
            JSON.stringify(path) +
            ", " +
            ir.value +
            ")?;",
        ]
      }
      return [
        indent +
          "check_literal_bool(" +
          value +
          ", " +
          JSON.stringify(path) +
          ", " +
          String(ir.value) +
          ")?;",
      ]
    case "enum":
      return []
    case "ref": {
      if (context.recursive.has(ir.name)) {
        const model = context.models.get(ir.name)
        const strings = model?.kind === "union" && model.members.find((member) => member.kind === "string")
        if (!strings || strings.kind !== "string") throw new Error("Missing JSON string bounds for " + ir.name)
        return [
          indent + "check_json_envelope(" + value + ", " + JSON.stringify(path) + ", " +
            strings.minLength + ", " + strings.maxLength + ")?;",
        ]
      }
      if (context.enums.has(ir.name)) {
        return []
      }
      const target = context.models.get(ir.name)
      if (
        target !== undefined &&
        (target.kind === "string" ||
          target.kind === "number" ||
          target.kind === "boolean" ||
          target.kind === "literal")
      ) {
        return rustItemValidation(target, context, access, path, indent, isReference)
      }
      return [
        indent +
          access +
          ".validate().map_err(|error| error.prefix(" +
          JSON.stringify(path) +
          "))?;",
      ]
    }
    default:
      return [
        indent +
          access +
          ".validate().map_err(|error| error.prefix(" +
          JSON.stringify(path) +
          "))?;",
      ]
  }
}

const rustValueValidation = (
  ir: IR,
  context: RustContext,
  access: string,
  path: string,
  indent: string,
  isReference: boolean,
): Array<string> => {
  switch (ir.kind) {
    case "array": {
      const lines = [
        indent +
          "check_array_len(&" +
          access +
          ", " +
          JSON.stringify(path) +
          ", " +
          ir.maxItems +
          ")?;",
      ]
      // Gateway failures need the exact turn and call, even when a batch repeats a tool.
      if (ir.items.kind === "ref" && ["GatewayMessage", "GatewayToolCall", "GatewayTool"].includes(ir.items.name)) {
        lines.push(indent + "for (index, item) in " + access + ".iter().enumerate() {")
        lines.push(indent + '    item.validate().map_err(|error| error.prefix(&format!("' + path + '[{index}]")))?;')
        lines.push(indent + "}")
        return lines
      }
      const itemLines = rustItemValidation(ir.items, context, "item", path, "", true)
      if (itemLines.length > 0) {
        lines.push(indent + "for item in " + access + ".iter() {")
        for (const line of itemLines) {
          lines.push(indent + "    " + line)
        }
        lines.push(indent + "}")
      }
      return lines
    }
    case "record": {
      const lines = [
        indent +
          "check_record_len(&" +
          access +
          ", " +
          JSON.stringify(path) +
          ", " +
          ir.maxProperties +
          ")?;",
      ]
      const keyProbe = rustItemValidation(ir.key, context, "key", path, "", true)
      const valueProbe = rustItemValidation(ir.value, context, "item", path, "", true)
      if (keyProbe.length > 0 || valueProbe.length > 0) {
        const keyName = keyProbe.length > 0 ? "key" : "_key"
        const itemName = valueProbe.length > 0 ? "item" : "_item"
        lines.push(indent + "for (" + keyName + ", " + itemName + ") in " + access + ".iter() {")
        for (const line of rustItemValidation(ir.key, context, keyName, path, indent + "    ", true)) {
          lines.push(line)
        }
        for (const line of rustItemValidation(ir.value, context, itemName, path, indent + "    ", true)) {
          lines.push(line)
        }
        lines.push(indent + "}")
      }
      return lines
    }
    default:
      return rustItemValidation(ir, context, access, path, indent, isReference)
  }
}

const rustFieldValidation = (
  field: IRField,
  context: RustContext,
  access: string,
  path: string,
  indent: string,
): Array<string> => {
  if (field.optional) {
    const inner = rustValueValidation(field.schema, context, "value", path, "", true)
    if (inner.length === 0) {
      return []
    }
    const lines = [indent + "if let Some(value) = &" + access + " {"]
    for (const line of inner) {
      lines.push(indent + "    " + line)
    }
    lines.push(indent + "}")
    return lines
  }
  return rustValueValidation(field.schema, context, access, path, indent, false)
}

const rustStruct = (
  name: string,
  ir: Extract<IR, { readonly kind: "object" }>,
  context: RustContext,
): string => {
  const lines: Array<string> = []
  lines.push("#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]")
  lines.push('#[serde(deny_unknown_fields, rename_all = "camelCase")]')
  lines.push("pub struct " + name + " {")
  for (const field of ir.fields) {
    const type = rustTypeOf(field.schema, context, name + pascalCase(field.name))
    const rename = serdeRename(field.name)
    if (rename !== undefined) {
      lines.push("    #[serde(rename = " + JSON.stringify(rename) + ")]")
    }
    if (field.optional) {
      lines.push('    #[serde(default, skip_serializing_if = "Option::is_none")]')
      lines.push("    pub " + rustFieldName(field.name) + ": Option<" + type + ">,")
    } else {
      lines.push("    pub " + rustFieldName(field.name) + ": " + type + ",")
    }
  }
  lines.push("}")
  lines.push("")
  lines.push("impl " + name + " {")
  lines.push("    pub fn validate(&self) -> Result<(), ContractError> {")
  for (const field of ir.fields) {
    for (const line of rustFieldValidation(
      field,
      context,
      "self." + rustFieldName(field.name),
      field.name,
      "        ",
    )) {
      lines.push(line)
    }
  }
  lines.push("        Ok(())")
  lines.push("    }")
  lines.push("}")
  return lines.join("\n")
}

const rustEnum = (name: string, ir: Extract<IR, { readonly kind: "enum" }>): string => {
  const lines: Array<string> = []
  lines.push("#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]")
  lines.push("pub enum " + name + " {")
  for (const value of ir.values) {
    lines.push("    #[serde(rename = " + JSON.stringify(value) + ")]")
    lines.push("    " + pascalCase(String(value)) + ",")
  }
  lines.push("}")
  return lines.join("\n")
}

const rustTagged = (
  name: string,
  ir: Extract<IR, { readonly kind: "tagged" }>,
  context: RustContext,
): string => {
  const lines: Array<string> = []
  lines.push("#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]")
  lines.push('#[serde(tag = "_tag", rename_all_fields = "camelCase")]')
  lines.push("pub enum " + name + " {")
  for (const variant of ir.variants) {
    lines.push("    #[serde(rename = " + JSON.stringify(variant.tag) + ")]")
    lines.push("    " + pascalCase(variant.tag) + " {")
    for (const field of variant.fields) {
      const type = rustTypeOf(
        field.schema,
        context,
        name + pascalCase(variant.tag) + pascalCase(field.name),
      )
      const rename = serdeRename(field.name)
      if (rename !== undefined) {
        lines.push("        #[serde(rename = " + JSON.stringify(rename) + ")]")
      }
      if (field.optional) {
        lines.push('        #[serde(default, skip_serializing_if = "Option::is_none")]')
        lines.push("        " + rustFieldName(field.name) + ": Option<" + type + ">,")
      } else {
        lines.push("        " + rustFieldName(field.name) + ": " + type + ",")
      }
    }
    lines.push("    },")
  }
  lines.push("}")
  lines.push("")
  lines.push("impl " + name + " {")
  lines.push("    pub fn validate(&self) -> Result<(), ContractError> {")
  lines.push("        match self {")
  for (const variant of ir.variants) {
    const perField = variant.fields.map((field) => ({
      field,
      body: rustFieldValidation(
        field,
        context,
        rustFieldName(field.name),
        field.name,
        "                ",
      ),
    }))
    const bindings = perField
      .map((entry) =>
        entry.body.length > 0
          ? rustFieldName(entry.field.name)
          : rustFieldName(entry.field.name) + ": _",
      )
      .join(", ")
    lines.push("            Self::" + pascalCase(variant.tag) + " { " + bindings + " } => {")
    for (const entry of perField) {
      for (const line of entry.body) {
        lines.push(line)
      }
    }
    lines.push("            }")
  }
  lines.push("        }")
  lines.push("        Ok(())")
  lines.push("    }")
  lines.push("}")
  return lines.join("\n")
}

const rustUnion = (
  name: string,
  ir: Extract<IR, { readonly kind: "union" }>,
  context: RustContext,
): string => {
  const lines: Array<string> = []
  lines.push("#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]")
  lines.push("#[serde(untagged)]")
  lines.push("pub enum " + name + " {")
  const members = ir.members.map((member, index) => {
    const hint = name + "Member" + String(index)
    const type = rustTypeOf(member, context, hint)
    return { variant: pascalCase(hint), type, ir: member }
  })
  for (const member of members) {
    lines.push("    " + member.variant + "(" + member.type + "),")
  }
  lines.push("}")
  lines.push("")
  lines.push("impl " + name + " {")
  lines.push("    pub fn validate(&self) -> Result<(), ContractError> {")
  lines.push("        match self {")
  for (const member of members) {
    const body = rustItemValidation(member.ir, context, "value", "", "", true)
    const binding = body.length > 0 ? "value" : "_value"
    lines.push("            Self::" + member.variant + "(" + binding + ") => {")
    for (const line of body) {
      lines.push("                " + line)
    }
    lines.push("            }")
  }
  lines.push("        }")
  lines.push("        Ok(())")
  lines.push("    }")
  lines.push("}")
  return lines.join("\n")
}

/** The generated Rust module of one contract family. */
export const emitRust = (
  family: string,
  models: ReadonlyArray<ContractModel>,
  recursive: ReadonlySet<string>,
  imports: ReadonlyArray<{ module: string; names: ReadonlyArray<string> }> = [],
  allModels: ReadonlyArray<ContractModel> = [],
): string => {
  const context: RustContext = {
    recursive,
    enums: new Set(allModels.filter((model) => model.ir.kind === "enum").map((model) => model.name)),
    models: new Map(allModels.map((model) => [model.name, model.ir])),
    queue: models.map((model) => ({ name: model.name, ir: model.ir })),
    defined: new Set(models.map((model) => model.name)),
  }
  const chunks: Array<string> = []
  while (context.queue.length > 0) {
    const item = context.queue.shift()!
    if (context.recursive.has(item.name)) {
      chunks.push("pub type " + item.name + " = serde_json::Value;")
      continue
    }
    switch (item.ir.kind) {
      case "object":
        chunks.push(rustStruct(item.name, item.ir, context))
        break
      case "tagged":
        chunks.push(rustTagged(item.name, item.ir, context))
        break
      case "enum":
        chunks.push(rustEnum(item.name, item.ir))
        break
      case "union":
        chunks.push(rustUnion(item.name, item.ir, context))
        break
      case "string":
        chunks.push("pub type " + item.name + " = String;")
        break
      case "number":
        chunks.push("pub type " + item.name + " = " + (item.ir.integer ? "i64" : "f64") + ";")
        break
      case "boolean":
        chunks.push("pub type " + item.name + " = bool;")
        break
      case "literal":
        chunks.push(
          "pub type " +
            item.name +
            " = " +
            (typeof item.ir.value === "string"
              ? "String"
              : typeof item.ir.value === "number"
                ? "i64"
                : "bool") +
            ";",
        )
        break
      default:
        chunks.push("pub type " + item.name + " = serde_json::Value;")
        break
    }
  }
  const body = chunks.join("\n\n")
  const helpers = new Set<string>()
  for (const match of body.matchAll(/\b(check_[a-z_]+)\(/g)) {
    helpers.add(match[1]!)
  }
  const helperList = [...helpers].sort()
  const header = [
    "// @generated by packages/protocol/scripts/generate.ts - DO NOT EDIT",
    "#![allow(clippy::all)]",
    "",
    "use serde::{Deserialize, Serialize};",
    "",
    ...(helperList.length > 0
      ? [
          "use crate::error::{",
          "    " + [...helperList, "ContractError"].sort().join(", "),
          "};",
          "",
        ]
      : ["use crate::error::ContractError;", ""]),
    ...imports.map(
      (entry) => "use crate::generated::" + entry.module + "::{" + entry.names.join(", ") + "};",
    ),
    ...(imports.length > 0 ? [""] : []),
  ].join("\n")
  return header + body + "\n"
}

export const RUST_MODULE_NAMES: Readonly<Record<string, string>> = {
  HostSurface: "host_surface",
  GoofArtifacts: "goof_artifacts",
  WireSidecar: "wire_sidecar",
  WireDesktop: "wire_desktop",
  WireServer: "wire_server",
  Package: "wire_package",
}

/** The generated Rust module list. */
export const emitRustModules = (families: ReadonlyArray<string>): string => {
  const lines: Array<string> = []
  lines.push("// @generated by packages/protocol/scripts/generate.ts - DO NOT EDIT")
  lines.push("")
  for (const family of families) {
    lines.push("pub mod " + (RUST_MODULE_NAMES[family] ?? family.toLowerCase()) + ";")
  }
  lines.push("pub mod metadata;")
  lines.push("")
  for (const family of families) {
    lines.push("pub use " + (RUST_MODULE_NAMES[family] ?? family.toLowerCase()) + "::*;")
  }
  lines.push("pub use metadata::*;")
  lines.push("")
  return lines.join("\n")
}

/** The OpenAPI 3.1 document of every endpoint. */
export const emitOpenApi = (
  models: ReadonlyArray<ContractModel>,
  endpoints: ReadonlyArray<HttpEndpoint>,
): string => {
  const byName = new Map(models.map((model) => [model.name, model]))
  const components: Record<string, Json> = {}
  for (const model of [...models].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    components[model.name] = jsonSchemaOf(model.ir, "#/components/schemas/")
  }
  const paths: Record<string, Record<string, Json>> = {}
  for (const endpoint of endpoints) {
    const operation: Record<string, Json> = {
      operationId: endpoint.operationId,
      summary: endpoint.summary,
    }
    const parameters: Array<Json> = []
    for (const parameter of endpoint.parameters) {
      parameters.push({
        name: parameter.name,
        in: parameter.in,
        required: parameter.required,
        schema: { type: "string" },
      })
    }
    if (endpoint.querySchema !== undefined) {
      const model = byName.get(endpoint.querySchema)
      if (model !== undefined && model.ir.kind === "object") {
        for (const field of model.ir.fields) {
          parameters.push({
            name: field.name,
            in: "query",
            required: !field.optional,
            schema: jsonSchemaOf(field.schema, "#/components/schemas/"),
          })
        }
      }
    }
    if (parameters.length > 0) {
      operation.parameters = parameters
    }
    if (endpoint.requestSchema !== undefined) {
      operation.requestBody = {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/" + endpoint.requestSchema },
          },
        },
      }
    }
    const responses: Record<string, Json> = {}
    if (endpoint.responseSchema !== undefined) {
      responses[String(endpoint.responseStatus)] = {
        description: "Response",
        content: {
          [endpoint.responseMediaType]: {
            schema: { $ref: "#/components/schemas/" + endpoint.responseSchema },
          },
        },
      }
    } else {
      responses[String(endpoint.responseStatus)] = {
        description: "Response",
        content: {
          [endpoint.responseMediaType]: { schema: { type: "string", format: "binary" } },
        },
      }
    }
    responses.default = {
      description: "Error",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProtocolError" },
        },
      },
    }
    if (endpoint.errorSchema !== undefined) {
      responses["400"] = {
        description: "Error",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/" + endpoint.errorSchema },
          },
        },
      }
    }
    operation.responses = responses
    const existing = paths[endpoint.path] ?? {}
    existing[endpoint.method] = operation
    paths[endpoint.path] = existing
  }
  const document: Record<string, Json> = {
    openapi: "3.1.0",
    "x-goofs-generated": true,
    info: {
      title: "Goofs Factory Protocol",
      version: "0.1.0",
      description: "Desktop loopback API and managed server API of the Goofs Factory protocol.",
    },
    paths,
    components: { schemas: components },
  }
  return stableJson(document)
}

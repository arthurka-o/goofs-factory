import type { AstCheck, AstNode } from "../src/bounded.ts"

/** A bounded contract node. Every node carries its limits. */
export type IR =
  | { readonly kind: "string"; readonly minLength: number; readonly maxLength: number }
  | {
      readonly kind: "number"
      readonly minimum: number
      readonly maximum: number
      readonly integer: boolean
      readonly exclusiveMinimum: boolean
      readonly exclusiveMaximum: boolean
    }
  | { readonly kind: "boolean" }
  | { readonly kind: "null" }
  | { readonly kind: "literal"; readonly value: string | number | boolean }
  | { readonly kind: "enum"; readonly values: ReadonlyArray<string | number> }
  | { readonly kind: "array"; readonly items: IR; readonly minItems: number; readonly maxItems: number }
  | {
      readonly kind: "record"
      readonly key: IR
      readonly value: IR
      readonly minProperties: number
      readonly maxProperties: number
    }
  | { readonly kind: "object"; readonly fields: ReadonlyArray<IRField>; readonly maxProperties: number }
  | { readonly kind: "union"; readonly members: ReadonlyArray<IR> }
  | { readonly kind: "tagged"; readonly variants: ReadonlyArray<IRVariant> }
  | { readonly kind: "ref"; readonly name: string }

export interface IRField {
  readonly name: string
  readonly schema: IR
  readonly optional: boolean
}

export interface IRVariant {
  readonly tag: string
  readonly fields: ReadonlyArray<IRField>
}

export class ContractBuildError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ContractBuildError"
  }
}

const ALLOWED_CHECKS: ReadonlySet<string> = new Set([
  "effect/schema/isMinLength",
  "effect/schema/isMaxLength",
  "effect/schema/isBetweenLength",
  "effect/schema/isGreaterThan",
  "effect/schema/isGreaterThanOrEqualTo",
  "effect/schema/isLessThan",
  "effect/schema/isLessThanOrEqualTo",
  "effect/schema/isBetween",
  "effect/schema/isInt",
  "effect/schema/isFinite",
  "effect/schema/isMinProperties",
  "effect/schema/isMaxProperties",
  "effect/schema/isBetweenProperties",
])

const MAX_DEPTH = 16
const MAX_UNION_MEMBERS = 32
const MAX_ENUM_VALUES = 64
const MAX_FIELDS = 64
const MAX_STRING_LENGTH = 65_536
const MAX_ARRAY_ITEMS = 4096
const MAX_PROPERTIES = 256

interface Payload {
  readonly minLength?: number
  readonly maxLength?: number
  readonly minimum?: number
  readonly maximum?: number
  readonly exclusiveMinimum?: number
  readonly exclusiveMaximum?: number
  readonly minProperties?: number
  readonly maxProperties?: number
}

const rawChecks = (node: AstNode): ReadonlyArray<AstCheck> =>
  (node.checks ?? [])
    .filter((check) => check._tag === "Filter")
    .map((check) => ({
      id: check.annotations?.representation?.id ?? "unknown",
      payload: check.annotations?.representation?.payload ?? null,
    }))

const payloadOf = (check: AstCheck): Payload => {
  const raw = check.payload
  if (raw === null || typeof raw !== "object") {
    return {}
  }
  return raw as Payload
}

export interface BuildContext {
  readonly names: ReadonlySet<string>
  readonly path: string
}

function check(context: BuildContext, message: string): never {
  throw new ContractBuildError(`${context.path}: ${message}`)
}

const assertAllowedChecks = (context: BuildContext, checks: ReadonlyArray<AstCheck>): void => {
  for (const entry of checks) {
    if (!ALLOWED_CHECKS.has(entry.id)) {
      check(context, `unsupported check "${entry.id}"`)
    }
  }
}

const stringBounds = (context: BuildContext, checks: ReadonlyArray<AstCheck>) => {
  let minLength = 0
  let maxLength: number | undefined
  for (const entry of checks) {
    const payload = payloadOf(entry)
    switch (entry.id) {
      case "effect/schema/isMinLength":
        minLength = Math.max(minLength, payload.minLength ?? 0)
        break
      case "effect/schema/isMaxLength":
        maxLength = payload.maxLength
        break
      case "effect/schema/isBetweenLength":
        minLength = Math.max(minLength, payload.minimum ?? 0)
        maxLength = payload.maximum
        break
      default:
        check(context, `check "${entry.id}" is not valid on a string`)
    }
  }
  if (maxLength === undefined) {
    check(context, "string without a maximum length")
  }
  if (maxLength > MAX_STRING_LENGTH) {
    check(context, `string maximum length ${maxLength} exceeds ${MAX_STRING_LENGTH}`)
  }
  return { minLength, maxLength }
}

const numberBounds = (context: BuildContext, checks: ReadonlyArray<AstCheck>) => {
  let minimum: number | undefined
  let maximum: number | undefined
  let exclusiveMinimum = false
  let exclusiveMaximum = false
  let integer = false
  let finite = false
  for (const entry of checks) {
    const payload = payloadOf(entry)
    switch (entry.id) {
      case "effect/schema/isFinite":
        finite = true
        break
      case "effect/schema/isInt":
        integer = true
        break
      case "effect/schema/isGreaterThan":
        minimum = payload.exclusiveMinimum
        exclusiveMinimum = true
        break
      case "effect/schema/isGreaterThanOrEqualTo":
        minimum = payload.minimum
        break
      case "effect/schema/isLessThan":
        maximum = payload.exclusiveMaximum
        exclusiveMaximum = true
        break
      case "effect/schema/isLessThanOrEqualTo":
        maximum = payload.maximum
        break
      case "effect/schema/isBetween": {
        minimum = payload.minimum
        maximum = payload.maximum
        exclusiveMinimum = payload.exclusiveMinimum !== undefined
        exclusiveMaximum = payload.exclusiveMaximum !== undefined
        break
      }
      default:
        check(context, `check "${entry.id}" is not valid on a number`)
    }
  }
  if (!finite) {
    check(context, "number without a finite check")
  }
  if (minimum === undefined || maximum === undefined) {
    check(context, "number without a minimum and a maximum")
  }
  return { minimum, maximum, integer, exclusiveMinimum, exclusiveMaximum }
}

const lengthBounds = (context: BuildContext, checks: ReadonlyArray<AstCheck>) => {
  let minItems = 0
  let maxItems: number | undefined
  for (const entry of checks) {
    const payload = payloadOf(entry)
    switch (entry.id) {
      case "effect/schema/isMinLength":
        minItems = Math.max(minItems, payload.minLength ?? 0)
        break
      case "effect/schema/isMaxLength":
        maxItems = payload.maxLength
        break
      case "effect/schema/isBetweenLength":
        minItems = Math.max(minItems, payload.minimum ?? 0)
        maxItems = payload.maximum
        break
      default:
        check(context, `check "${entry.id}" is not valid on an array`)
    }
  }
  if (maxItems === undefined) {
    check(context, "array without a maximum item count")
  }
  if (maxItems > MAX_ARRAY_ITEMS) {
    check(context, `array maximum item count ${maxItems} exceeds ${MAX_ARRAY_ITEMS}`)
  }
  return { minItems, maxItems }
}

const propertyBounds = (context: BuildContext, checks: ReadonlyArray<AstCheck>) => {
  let minProperties = 0
  let maxProperties: number | undefined
  for (const entry of checks) {
    const payload = payloadOf(entry)
    switch (entry.id) {
      case "effect/schema/isMinProperties":
        minProperties = Math.max(minProperties, payload.minProperties ?? 0)
        break
      case "effect/schema/isMaxProperties":
        maxProperties = payload.maxProperties
        break
      case "effect/schema/isBetweenProperties":
        minProperties = Math.max(minProperties, payload.minimum ?? 0)
        maxProperties = payload.maximum
        break
      default:
        check(context, `check "${entry.id}" is not valid on an object`)
    }
  }
  return { minProperties, maxProperties }
}

const isAsciiIdentifier = (value: string): boolean => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value)

const buildNode = (
  node: AstNode,
  context: BuildContext,
  isRoot: boolean,
  depth: number,
): IR => {
  if (depth > MAX_DEPTH) {
    check(context, `nesting depth exceeds ${MAX_DEPTH}`)
  }
  const identifier = node.annotations?.identifier
  if (!isRoot && identifier !== undefined && context.names.has(identifier)) {
    return { kind: "ref", name: identifier }
  }
  const checks = rawChecks(node)
  assertAllowedChecks(context, checks)

  switch (node._tag) {
    case "Suspend": {
      if (identifier !== undefined && context.names.has(identifier)) {
        return { kind: "ref", name: identifier }
      }
      if (typeof node.thunk !== "function") {
        check(context, "suspend without a thunk")
      }
      return buildNode(node.thunk!(), context, isRoot, depth + 1)
    }
    case "String": {
      const bounds = stringBounds(context, checks)
      return { kind: "string", minLength: bounds.minLength, maxLength: bounds.maxLength }
    }
    case "Number": {
      const bounds = numberBounds(context, checks)
      return {
        kind: "number",
        minimum: bounds.minimum,
        maximum: bounds.maximum,
        integer: bounds.integer,
        exclusiveMinimum: bounds.exclusiveMinimum,
        exclusiveMaximum: bounds.exclusiveMaximum,
      }
    }
    case "Boolean":
      return { kind: "boolean" }
    case "Null":
      return { kind: "null" }
    case "Literal": {
      const literal = node.literal
      if (typeof literal === "string" || typeof literal === "number" || typeof literal === "boolean") {
        return { kind: "literal", value: literal }
      }
      check(context, "unsupported literal")
    }
    case "Undefined":
      check(context, "undefined is not allowed in a contract")
    case "Arrays": {
      const element = node.rest?.[0] ?? node.elements?.[0]
      if (element === undefined) {
        check(context, "array without an element schema")
      }
      const bounds = lengthBounds(context, checks)
      return {
        kind: "array",
        items: buildNode(element, context, false, depth + 1),
        minItems: bounds.minItems,
        maxItems: bounds.maxItems!,
      }
    }
    case "Objects": {
      const properties = node.propertySignatures ?? []
      const indexes = node.indexSignatures ?? []
      if (properties.length === 0 && indexes.length === 1) {
        const index = indexes[0]!
        const bounds = propertyBounds(context, checks)
        if (bounds.maxProperties === undefined) {
          check(context, "record without a maximum property count")
        }
        if (bounds.maxProperties > MAX_PROPERTIES) {
          check(context, `record maximum property count ${bounds.maxProperties} exceeds ${MAX_PROPERTIES}`)
        }
        return {
          kind: "record",
          key: buildNode(index.parameter, context, false, depth + 1),
          value: buildNode(index.type, context, false, depth + 1),
          minProperties: bounds.minProperties,
          maxProperties: bounds.maxProperties,
        }
      }
      if (indexes.length > 0) {
        check(context, "object mixes declared properties with an index signature")
      }
      if (properties.length > MAX_FIELDS) {
        check(context, `object has ${properties.length} properties, more than ${MAX_FIELDS}`)
      }
      const fields = properties.map((property) => {
        if (!isAsciiIdentifier(property.name)) {
          check(context, `property name "${property.name}" is not an ascii identifier`)
        }
        const optional = property.type.context?.isOptional === true
        return {
          name: property.name,
          schema: buildNode(property.type, context, false, depth + 1),
          optional,
        }
      })
      const bounds = propertyBounds(context, checks)
      return {
        kind: "object",
        fields,
        maxProperties: bounds.maxProperties ?? properties.length,
      }
    }
    case "Union": {
      const sources = (node.types ?? []).filter((member) => member._tag !== "Undefined")
      if (sources.length === 0) {
        check(context, "union without members")
      }
      const usable = sources.map((member) => buildNode(member, context, false, depth + 1))
      if (usable.length > MAX_UNION_MEMBERS) {
        check(context, `union has ${usable.length} members, more than ${MAX_UNION_MEMBERS}`)
      }
      if (usable.every((member) => member.kind === "literal")) {
        const values = usable.map((member) => (member as { value: string | number | boolean }).value)
        const first = values[0]
        if (values.every((value) => typeof value === typeof first) && typeof first !== "boolean") {
          if (values.length > MAX_ENUM_VALUES) {
            check(context, `enum has ${values.length} values, more than ${MAX_ENUM_VALUES}`)
          }
          return { kind: "enum", values: values as ReadonlyArray<string | number> }
        }
      }
      const tagged = asTagged(usable)
      if (tagged !== undefined) {
        return tagged
      }
      return { kind: "union", members: usable }
    }
    default:
      check(context, `unsupported schema node "${node._tag}"`)
  }
}

const asTagged = (members: ReadonlyArray<IR>): IR | undefined => {
  const variants: Array<IRVariant> = []
  for (const member of members) {
    if (member.kind !== "object") {
      return undefined
    }
    const tagField = member.fields.find((field) => field.name === "_tag")
    if (tagField === undefined || tagField.schema.kind !== "literal") {
      return undefined
    }
    const tag = tagField.schema.value
    if (typeof tag !== "string") {
      return undefined
    }
    variants.push({ tag, fields: member.fields.filter((field) => field.name !== "_tag") })
  }
  if (variants.length === 0) {
    return undefined
  }
  return { kind: "tagged", variants }
}

/** Builds the bounded representation of a schema. */
export const buildIr = (node: AstNode, names: ReadonlySet<string>, path: string): IR =>
  buildNode(node, { names, path }, true, 0)

/** Collects every schema name a node depends on. */
export const referencesOf = (ir: IR, into: Set<string> = new Set()): Set<string> => {
  switch (ir.kind) {
    case "ref":
      into.add(ir.name)
      break
    case "array":
      referencesOf(ir.items, into)
      break
    case "record":
      referencesOf(ir.key, into)
      referencesOf(ir.value, into)
      break
    case "object":
      for (const field of ir.fields) {
        referencesOf(field.schema, into)
      }
      break
    case "union":
      for (const member of ir.members) {
        referencesOf(member, into)
      }
      break
    case "tagged":
      for (const variant of ir.variants) {
        for (const field of variant.fields) {
          referencesOf(field.schema, into)
        }
      }
      break
    default:
      break
  }
  return into
}

/** Finds the names a schema refers to directly. */
export const directReferencesOf = (ir: IR): ReadonlyArray<string> => [...referencesOf(ir)]

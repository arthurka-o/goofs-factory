import { createHash } from "node:crypto"
import { Result, Schema, SchemaIssue } from "effect"

/** Stable error triple across TS/Rust validators; the message never echoes rejected values. */
export interface ContractIssue {
  readonly tag: string
  readonly path: string
  readonly message: string
}

export interface DecodeFailure {
  readonly tag: "invalid_request"
  readonly issues: ReadonlyArray<ContractIssue>
}

export type DecodeOutcome<A> = Result.Result<A, DecodeFailure>

/** Recursive JSON envelopes share structure, while source text and goof state have different limits. */
export function jsonEnvelope(identifier: string, strings: Schema.Top): Schema.Top {
  const nested = Schema.suspend(() => value).annotate({ identifier })
  const value: Schema.Top = Schema.Union([
    strings,
    Schema.Finite.check(Schema.isBetween({ minimum: -1_000_000_000, maximum: 1_000_000_000 })),
    Schema.Boolean,
    Schema.Null,
    Schema.Array(nested).check(Schema.isMaxLength(32)),
    Schema.Record(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)), nested)
      .check(Schema.isMaxProperties(64)),
  ])
  return value.annotate({ identifier })
}

/** Bounded, non-empty string. */
export const BoundedString = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max))

/** Bounded finite number. */
export const BoundedNumber = (minimum: number, maximum: number) =>
  Schema.Finite.check(Schema.isBetween({ minimum, maximum }))

/** Bounded finite integer. */
export const BoundedInt = (minimum: number, maximum: number) =>
  Schema.Finite.check(Schema.isInt(), Schema.isBetween({ minimum, maximum }))

/** Bounded array. */
export const BoundedArray = <S extends Schema.Top>(item: S, max: number) =>
  Schema.Array(item).check(Schema.isMaxLength(max))

/** Bounded closed record. */
export const BoundedRecord = <K extends Schema.Record.Key, V extends Schema.Constraint>(
  key: K,
  value: V,
  max: number,
) => Schema.Record(key, value).check(Schema.isMaxProperties(max))

/** Bounded closed object. */
export const BoundedObject = <F extends Schema.Struct.Fields>(fields: F, max: number) =>
  Schema.Struct(fields).check(Schema.isMaxProperties(max))

/** Optional key: absent is accepted, an explicit null is rejected. */
export const Optional = <S extends Schema.Top>(schema: S) => Schema.optionalKey(schema)

/** Lowercase hexadecimal digest carried as an opaque bounded string. */
export const Sha256 = () => BoundedString(64)

/** Millisecond timestamp on the Unix epoch. */
export const TimestampMs = () => BoundedInt(0, 4_102_444_800_000)

/** ISO-8601 instant carried as an opaque bounded string. */
export const Timestamp = () => BoundedString(40)

/** Short opaque identifier. */
export const Identifier = () => BoundedString(64)

/** Relative path inside a package or workspace. */
export const RelativePath = () => BoundedString(256)

/** Free-form human text. */
export const Text = () => BoundedString(1024)

/** Short human text. */
export const ShortText = () => BoundedString(256)

const typeName = (ast: unknown): string => {
  const tag = (ast as { readonly _tag?: string } | undefined)?._tag
  switch (tag) {
    case "String":
      return "string"
    case "Number":
      return "number"
    case "Boolean":
      return "boolean"
    case "Null":
      return "null"
    case "Undefined":
      return "undefined"
    case "Literal":
      return "literal"
    case "Arrays":
      return "array"
    case "Objects":
      return "object"
    case "Union":
      return "union"
    default:
      return "value"
  }
}

const expectedOf = (issue: SchemaIssue.Issue): string | undefined => {
  const filter = (issue as { readonly filter?: { readonly annotations?: { readonly expected?: string } } }).filter
  const annotations = (issue as { readonly annotations?: { readonly expected?: string } }).annotations
  return filter?.annotations?.expected ?? annotations?.expected
}

/** Flattens Effect Schema issues into stable `{ tag, path, message }` triples without values. */
export const flattenIssue = (
  issue: SchemaIssue.Issue,
  prefix: ReadonlyArray<string> = [],
): ReadonlyArray<ContractIssue> => {
  switch (issue._tag) {
    case "Pointer":
      return flattenIssue(issue.issue, [...prefix, ...issue.path.map(String)])
    case "Filter": {
      const expected = expectedOf(issue)
      if (expected !== undefined) {
        return [{ tag: "Filter", path: prefix.join("."), message: expected }]
      }
      return flattenIssue(issue.issue, prefix)
    }
    case "Encoding":
      return flattenIssue(issue.issue, prefix)
    case "Composite":
    case "AnyOf": {
      const nested = issue.issues.flatMap((entry) => flattenIssue(entry, prefix))
      if (nested.length > 0) {
        return nested
      }
      return [
        {
          tag: issue._tag,
          path: prefix.join("."),
          message: issue._tag === "AnyOf" ? "Expected one of the allowed values" : "Expected a valid value",
        },
      ]
    }
    case "OneOf":
      return [{ tag: "OneOf", path: prefix.join("."), message: "Expected exactly one member to match" }]
    case "InvalidType":
      return [{ tag: "InvalidType", path: prefix.join("."), message: `Expected ${typeName(issue.ast)}` }]
    case "InvalidValue":
      return [{ tag: "InvalidValue", path: prefix.join("."), message: "Expected a valid value" }]
    case "MissingKey":
      return [{ tag: "MissingKey", path: prefix.join("."), message: "Expected a value for the missing key" }]
    case "UnexpectedKey":
      return [{ tag: "UnexpectedKey", path: prefix.join("."), message: "Unexpected key" }]
    case "Forbidden":
      return [{ tag: "Forbidden", path: prefix.join("."), message: "Forbidden" }]
    default:
      return [
        {
          tag: (issue as { readonly _tag: string })._tag,
          path: prefix.join("."),
          message: "Invalid value",
        },
      ]
  }
}

const decodeOptions = {
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
} as const

/** Decodes an untrusted value against a contract without echoing rejected content. */
export const decodeBoundary = <S extends Schema.Constraint>(
  schema: S,
  input: unknown,
): DecodeOutcome<S["Type"]> => {
  const outcome = Schema.decodeUnknownResult(schema as never, decodeOptions)(input)
  if (Result.isSuccess(outcome)) {
    return Result.succeed(outcome.success as S["Type"])
  }
  return Result.fail({ tag: "invalid_request", issues: flattenIssue(outcome.failure.issue) })
}

/** Validates an untrusted value and returns the stable issue triples. */
export const validateBoundary = <S extends Schema.Constraint>(
  schema: S,
  input: unknown,
): ReadonlyArray<ContractIssue> => {
  const outcome = decodeBoundary(schema, input)
  if (Result.isSuccess(outcome)) {
    return []
  }
  return outcome.failure.issues
}

/** Encodes a typed value into its wire representation. */
export const encode = <S extends Schema.Constraint>(schema: S, value: S["Type"]): S["Encoded"] =>
  Schema.encodeSync(schema as never)(value as never) as S["Encoded"]

/** Canonical JSON: sorted keys, no insignificant whitespace, no undefined, for fingerprints. */
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value)
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("non-finite JSON number")
    }
    return JSON.stringify(Object.is(value, -0) ? 0 : value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`
  }
  throw new TypeError(`non-JSON value: ${typeof value}`)
}

/** SHA-256 fingerprint of the canonical JSON form of a value. */
export const fingerprint = (value: unknown): string =>
  `sha256:${createHash("sha256").update(canonicalJson(value), "utf8").digest("hex")}`

export interface AstCheck {
  readonly id: string
  readonly payload: unknown
}

export interface AstNode {
  readonly _tag: string
  readonly annotations?: { readonly identifier?: string }
  readonly checks?: ReadonlyArray<{
    readonly _tag: string
    readonly annotations?: { readonly representation?: { readonly id: string; readonly payload?: unknown } }
  }>
  readonly propertySignatures?: ReadonlyArray<{ readonly name: string; readonly type: AstNode }>
  readonly indexSignatures?: ReadonlyArray<{ readonly parameter: AstNode; readonly type: AstNode }>
  readonly types?: ReadonlyArray<AstNode>
  readonly elements?: ReadonlyArray<AstNode>
  readonly rest?: ReadonlyArray<AstNode>
  readonly literal?: unknown
  readonly thunk?: () => AstNode
  readonly context?: { readonly isOptional?: boolean }
}

export interface WalkedNode {
  readonly tag: string
  readonly identifier: string | undefined
  readonly checks: ReadonlyArray<AstCheck>
  readonly children: ReadonlyArray<WalkedNode>
}

const astOf = (schema: Schema.Top): AstNode => (schema as unknown as { readonly ast: AstNode }).ast

const checksOf = (node: AstNode): ReadonlyArray<AstCheck> =>
  (node.checks ?? [])
    .filter((check) => check._tag === "Filter")
    .map((check) => ({
      id: check.annotations?.representation?.id ?? "unknown",
      payload: check.annotations?.representation?.payload ?? null,
    }))

/** Walks a schema and reports each node's bound checks; the generator enforces the subset. */
export const walkSchema = (schema: Schema.Top, visit: (node: WalkedNode) => void): void => {
  const seen = new Set<AstNode>()

  const walk = (node: AstNode): WalkedNode => {
    const children: Array<WalkedNode> = []
    if (seen.has(node)) {
      return { tag: node._tag, identifier: node.annotations?.identifier, checks: checksOf(node), children }
    }
    seen.add(node)
    for (const property of node.propertySignatures ?? []) {
      children.push(walk(property.type))
    }
    for (const index of node.indexSignatures ?? []) {
      children.push(walk(index.parameter))
      children.push(walk(index.type))
    }
    for (const member of node.types ?? []) {
      children.push(walk(member))
    }
    for (const element of node.elements ?? []) {
      children.push(walk(element))
    }
    for (const rest of node.rest ?? []) {
      children.push(walk(rest))
    }
    const walked: WalkedNode = {
      tag: node._tag,
      identifier: node.annotations?.identifier,
      checks: checksOf(node),
      children,
    }
    visit(walked)
    return walked
  }

  walk(astOf(schema))
}

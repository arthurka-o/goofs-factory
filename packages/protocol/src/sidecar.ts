import { Schema } from "effect"
import {
  BoundedArray,
  BoundedInt,
  BoundedNumber,
  BoundedString,
  Identifier,
  Optional,
  RelativePath,
  Sha256,
  ShortText,
  Text,
  TimestampMs,
} from "./bounded.ts"
import { BoundedJsonValue } from "./goof.ts"

/** Methods the desktop can call on the sidecar. */
export const SidecarMethod = Schema.Literals([
  "ping",
  "validateGoof",
  "bundleLogic",
  "bundleView",
  "compilePanel",
  "typecheck",
  "lint",
  "generateDraft",
]).annotate({ identifier: "SidecarMethod" })

/** Parameters of a sidecar request, keyed by the method that receives them. */
export const SidecarParams = Schema.TaggedUnion({
  ping: {},
  validateGoof: {
    packagePath: RelativePath(),
  },
  bundleLogic: {
    entryFile: RelativePath(),
    outFile: RelativePath(),
  },
  bundleView: {
    entryFile: RelativePath(),
    outFile: RelativePath(),
  },
  compilePanel: {
    entryFile: RelativePath(),
    outFile: RelativePath(),
  },
  typecheck: {
    files: BoundedArray(RelativePath(), 64),
  },
  lint: {
    files: BoundedArray(RelativePath(), 64),
  },
  generateDraft: {
    goal: Text(),
    hints: Optional(BoundedArray(ShortText(), 32)),
  },
}).annotate({ identifier: "SidecarParams" })

/** A request sent to the sidecar. */
export const SidecarRequest = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Identifier(),
  method: SidecarMethod,
  params: SidecarParams,
}).annotate({ identifier: "SidecarRequest" })

/** Progress notification emitted by the sidecar. */
export const SidecarProgress = Schema.Struct({
  id: Identifier(),
  stage: BoundedString(64),
  message: Optional(Text()),
  percent: Optional(BoundedInt(0, 100)),
}).annotate({ identifier: "SidecarProgress" })

/** Cancellation of an in-flight sidecar request. */
export const SidecarCancel = Schema.Struct({
  id: Identifier(),
  reason: Optional(ShortText()),
}).annotate({ identifier: "SidecarCancel" })

/** Successful result of a sidecar request. */
export const SidecarResult = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Identifier(),
  ok: Schema.Literal(true),
  value: BoundedJsonValue,
}).annotate({ identifier: "SidecarResult" })

/** Error body of a failed sidecar request. */
export const SidecarErrorBody = Schema.Struct({
  tag: BoundedString(64),
  message: BoundedString(512),
  path: Optional(BoundedString(256)),
  expected: Optional(BoundedString(256)),
  retryable: Schema.Boolean,
  logRef: Optional(Sha256()),
}).annotate({ identifier: "SidecarErrorBody" })

/** Failed result of a sidecar request. */
export const SidecarError = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Identifier(),
  ok: Schema.Literal(false),
  error: SidecarErrorBody,
}).annotate({ identifier: "SidecarError" })

/** Every envelope the sidecar exchanges over stdio. */
export const SidecarRpc = Schema.Union([
  SidecarRequest,
  SidecarProgress,
  SidecarCancel,
  SidecarResult,
  SidecarError,
]).annotate({ identifier: "SidecarRpc" })

/** Result of a sidecar bundle job. */
export const SidecarBundleResult = Schema.Struct({
  outFile: RelativePath(),
  digest: Sha256(),
  byteLength: BoundedInt(0, 268_435_456),
  warnings: BoundedArray(ShortText(), 64),
}).annotate({ identifier: "SidecarBundleResult" })

/** One diagnostic reported by the sidecar. */
export const SidecarDiagnostic = Schema.Struct({
  code: BoundedString(64),
  path: RelativePath(),
  severity: Schema.Literals(["error", "warning", "info"]),
  expected: Optional(BoundedString(256)),
  message: BoundedString(512),
}).annotate({ identifier: "SidecarDiagnostic" })

/** Result of a sidecar typecheck or lint job. */
export const SidecarCheckResult = Schema.Struct({
  ok: Schema.Boolean,
  diagnostics: BoundedArray(SidecarDiagnostic, 256),
  durationMs: BoundedInt(0, 600_000),
}).annotate({ identifier: "SidecarCheckResult" })

/** Bounds of a generated draft. */
export const SidecarDraftLimits = Schema.Struct({
  maxFiles: BoundedInt(1, 1024),
  maxBytes: BoundedInt(1, 268_435_456),
  maxTokens: BoundedInt(1, 4_000_000),
}).annotate({ identifier: "SidecarDraftLimits" })

/** A number reported by the sidecar. */
export const SidecarMetric = Schema.Struct({
  name: BoundedString(64),
  value: BoundedNumber(-1_000_000_000, 1_000_000_000),
  atMs: TimestampMs(),
}).annotate({ identifier: "SidecarMetric" })

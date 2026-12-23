import { Schema } from "effect"
import { BoundedString, Optional, Sha256 } from "./bounded.ts"

/** Stable error tags shared by every family. */
export const ProtocolErrorTag = Schema.Literals([
  "invalid_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "payload_too_large",
  "quota_exceeded",
  "rate_limited",
  "cancelled",
  "unavailable",
  "internal",
]).annotate({ identifier: "ProtocolErrorTag" })

/** Error envelope returned by every boundary. */
export const ProtocolError = Schema.Struct({
  tag: ProtocolErrorTag,
  message: BoundedString(512),
  fieldPath: Optional(BoundedString(256)),
  expected: Optional(BoundedString(256)),
  retryable: Schema.Boolean,
  logRef: Optional(Sha256()),
  requestId: Optional(BoundedString(64)),
}).annotate({ identifier: "ProtocolError" })

/** Trust level of a package signature. */
export const SignatureStatus = Schema.Literals(["curated", "unsigned", "invalid"]).annotate({
  identifier: "SignatureStatus",
})

/** Operation identifier used by idempotent server calls. */
export const IdempotencyKey = Schema.String.annotate({ identifier: "IdempotencyKey" }).check(
  Schema.isMinLength(8),
  Schema.isMaxLength(128),
)

/** Short opaque request identifier. */
export const RequestId = Schema.String.annotate({ identifier: "RequestId" }).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
)

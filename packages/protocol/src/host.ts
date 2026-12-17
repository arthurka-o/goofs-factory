import { Schema } from "effect"
import {
  BoundedArray,
  BoundedInt,
  BoundedString,
  Optional,
  Sha256,
  ShortText,
  TimestampMs,
} from "./bounded.ts"

/** Integrations the host can expose to a goof. */
export const IntegrationId = Schema.Literals([
  "chat",
  "twitch",
  "tts",
  "llm",
  "obs",
  "host",
  "audio",
  "scene",
  "workspace",
]).annotate({ identifier: "IntegrationId" })

/** Effect of a permission rule. Deny wins over ask, ask wins over allow. */
export const Effect = Schema.Literals(["allow", "ask", "deny"]).annotate({ identifier: "Effect" })

/** Actions a goof can request from the host. */
export const PermissionAction = Schema.Literals([
  "chat.send",
  "twitch.chat.read",
  "twitch.chat.send",
  "twitch.stream.read",
  "twitch.events.read",
  "twitch.poll.manage",
  "twitch.prediction.manage",
  "twitch.points.manage",
  "tts.speak",
  "llm.complete",
  "obs.state.read",
  "obs.scene.switch",
  "obs.input.write",
  "obs.filter.write",
  "scene.draw",
  "audio.play",
  "state.read",
  "state.write",
  "controls.update",
]).annotate({ identifier: "PermissionAction" })

/** Resource pattern a rule or grant applies to. */
export const PermissionResource = Schema.String.annotate({ identifier: "PermissionResource" }).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
)

/** One ordered entry of the host permission policy. */
export const PermissionRule = Schema.Struct({
  action: PermissionAction,
  resource: PermissionResource,
  effect: Effect,
}).annotate({ identifier: "PermissionRule" })

/** Explicit permission granted to a goof. */
export const PermissionGrant = Schema.Struct({
  action: PermissionAction,
  resource: PermissionResource,
  effect: Effect,
}).annotate({ identifier: "PermissionGrant" })

/** Outcome of evaluating the permission policy. */
export const PermissionDecision = Schema.Struct({
  decision: Effect,
  matchedRule: Optional(PermissionRule),
  requiresApproval: Schema.Boolean,
}).annotate({ identifier: "PermissionDecision" })

/** Capabilities accepted by the user, pinned to a package digest. */
export const PermissionConsent = Schema.Struct({
  packageDigest: Sha256(),
  treeSha256: Sha256(),
  capabilities: BoundedArray(PermissionGrant, 64),
  acceptedAtMs: TimestampMs(),
}).annotate({ identifier: "PermissionConsent" })

/** Runtime limits of a host binding. */
export const HostBindingLimits = Schema.Struct({
  maxBytes: BoundedInt(0, 67_108_864),
  maxItems: BoundedInt(0, 1_000_000),
  timeoutMs: BoundedInt(0, 600_000),
  ratePerMinute: BoundedInt(0, 100_000),
}).annotate({ identifier: "HostBindingLimits" })

/** Retry behaviour of a host binding. */
export const HostBindingRetryPolicy = Schema.Struct({
  maxAttempts: BoundedInt(0, 10),
  backoffMs: BoundedInt(0, 60_000),
  retryableTags: BoundedArray(ShortText(), 16),
}).annotate({ identifier: "HostBindingRetryPolicy" })

/** One input of the binding fingerprint. */
export const HostBindingFingerprintInput = Schema.Struct({
  name: ShortText(),
  value: BoundedString(512),
}).annotate({ identifier: "HostBindingFingerprintInput" })

/** Description of one callable host binding. */
export const HostBindingDescriptor = Schema.Struct({
  id: BoundedString(64),
  integration: IntegrationId,
  action: PermissionAction,
  resourcePattern: PermissionResource,
  argsSchemaRef: BoundedString(256),
  resultSchemaRef: BoundedString(256),
  limits: HostBindingLimits,
  cancellable: Schema.Boolean,
  retryPolicy: HostBindingRetryPolicy,
  fingerprintInputs: BoundedArray(HostBindingFingerprintInput, 32),
}).annotate({ identifier: "HostBindingDescriptor" })

/** The whole host surface a runtime can see. */
export const HostSurfaceManifest = Schema.Struct({
  bindings: BoundedArray(HostBindingDescriptor, 256),
  permissionActions: BoundedArray(PermissionAction, 64),
  fingerprint: Sha256(),
}).annotate({ identifier: "HostSurfaceManifest" })

/** One binding a goof actually used. */
export const UsedSurfaceToken = Schema.Struct({
  bindingId: BoundedString(64),
  schemaFingerprint: Sha256(),
}).annotate({ identifier: "UsedSurfaceToken" })

/** Exact fingerprint of the host surface a goof used. */
export const UsedSurfaceFingerprint = Schema.Struct({
  tokens: BoundedArray(UsedSurfaceToken, 256),
  sha256: Sha256(),
}).annotate({ identifier: "UsedSurfaceFingerprint" })

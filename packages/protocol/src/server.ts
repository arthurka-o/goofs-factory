import { Schema } from "effect"
import {
  BoundedArray,
  BoundedInt,
  BoundedString,
  Identifier,
  jsonEnvelope,
  Optional,
  Sha256,
  ShortText,
  Text,
  Timestamp,
  TimestampMs,
} from "./bounded.ts"
import { IdempotencyKey, RequestId } from "./common.ts"
import { BoundedJsonValue, ExtensionDependency, GoofScenario } from "./goof.ts"
import { IntegrationId, PermissionGrant } from "./host.ts"

/** Operations the managed gateway exposes. */
export const GatewayOperation = Schema.Literals(["llm.complete", "tts.speak"]).annotate({
  identifier: "GatewayOperation",
})

/** Text may be empty when an assistant message only carries tool calls. */
const GatewayOutputText = () => Schema.String.check(Schema.isMaxLength(65_536))

/** One structured tool the managed gateway may call. */
export const GatewayTool = Schema.Struct({
  name: BoundedString(64),
  description: Optional(Text()),
  parameters: BoundedJsonValue,
}).annotate({ identifier: "GatewayTool" })

/** Tool calls carry source files, including intentional empty writes. */
export const GatewayToolArguments = jsonEnvelope("GatewayToolArguments", GatewayOutputText())

/** One structured tool call returned by the managed gateway. */
export const GatewayToolCall = Schema.Struct({
  id: Optional(BoundedString(256)),
  name: BoundedString(64),
  arguments: GatewayToolArguments,
}).annotate({ identifier: "GatewayToolCall" })

/** One chat message sent to the managed gateway. */
export const GatewayMessage = Schema.Struct({
  role: Schema.Literals(["system", "user", "assistant", "tool"]),
  content: GatewayOutputText(),
  toolCalls: Optional(BoundedArray(GatewayToolCall, 64)),
  toolCallId: Optional(BoundedString(256)),
}).annotate({ identifier: "GatewayMessage" })

/** Input of a managed gateway call. */
export const GatewayInput = Schema.TaggedUnion({
  "llm.complete": {
    messages: BoundedArray(GatewayMessage, 256),
    tools: Optional(BoundedArray(GatewayTool, 64)),
  },
  "tts.speak": {
    text: Text(),
    voice: Optional(BoundedString(64)),
  },
}).annotate({ identifier: "GatewayInput" })

/** A managed gateway call. */
export const GatewayRequest = Schema.Struct({
  requestId: RequestId,
  idempotencyKey: IdempotencyKey,
  operation: GatewayOperation,
  model: BoundedString(128),
  input: GatewayInput,
  maxTokens: Optional(BoundedInt(1, 1_000_000)),
}).annotate({ identifier: "GatewayRequest" })

/** Output of a managed gateway call. */
export const GatewayOutput = Schema.TaggedUnion({
  "llm.complete": {
    text: GatewayOutputText(),
    toolCalls: Optional(BoundedArray(GatewayToolCall, 64)),
  },
  "tts.speak": {
    audioUrl: Optional(BoundedString(512)),
    durationMs: Optional(BoundedInt(0, 600_000)),
  },
}).annotate({ identifier: "GatewayOutput" })

/** Token and character usage of a managed gateway call. */
export const GatewayUsage = Schema.Struct({
  inputTokens: Optional(BoundedInt(0, 100_000_000)),
  outputTokens: Optional(BoundedInt(0, 100_000_000)),
  characters: Optional(BoundedInt(0, 100_000_000)),
  estimated: Schema.Boolean,
}).annotate({ identifier: "GatewayUsage" })

/** Why a gateway call stopped. */
export const GatewayFinishReason = Schema.Literals(["stop", "length", "cancelled", "error"]).annotate({
  identifier: "GatewayFinishReason",
})

/** Result of a managed gateway call. */
export const GatewayResult = Schema.Struct({
  requestId: RequestId,
  output: GatewayOutput,
  usage: GatewayUsage,
  finishReason: GatewayFinishReason,
}).annotate({ identifier: "GatewayResult" })

/** Safe error tags of the managed gateway. */
export const GatewayErrorTag = Schema.Literals([
  "unauthorized",
  "model_not_allowed",
  "payload_too_large",
  "quota_exceeded",
  "rate_limited",
  "cancelled",
  "upstream_failed",
  "kill_switch",
  "internal",
]).annotate({ identifier: "GatewayErrorTag" })

/** Error envelope of the managed gateway. It never carries content. */
export const GatewayError = Schema.Struct({
  tag: GatewayErrorTag,
  message: BoundedString(512),
  retryable: Schema.Boolean,
  charged: Schema.Boolean,
  logRef: Optional(Sha256()),
}).annotate({ identifier: "GatewayError" })

/** Kind of a usage ledger entry. */
export const UsageLedgerKind = Schema.Literals(["reserve", "settle", "refund"]).annotate({
  identifier: "UsageLedgerKind",
})

/** One append-only usage ledger entry. */
export const UsageLedgerEntry = Schema.Struct({
  entryId: Identifier(),
  accountId: Identifier(),
  requestId: RequestId,
  idempotencyKey: IdempotencyKey,
  kind: UsageLedgerKind,
  reservationId: Optional(Identifier()),
  units: BoundedInt(0, 100_000_000),
  vendorReportedUnits: Optional(BoundedInt(0, 100_000_000)),
  createdAtMs: TimestampMs(),
}).annotate({ identifier: "UsageLedgerEntry" })

/** Reserve the worst case usage before a call leaves the desktop. */
export const UsageReserveRequest = Schema.Struct({
  requestId: RequestId,
  idempotencyKey: IdempotencyKey,
  operation: GatewayOperation,
  estimatedUnits: BoundedInt(0, 100_000_000),
}).annotate({ identifier: "UsageReserveRequest" })

/** The reservation granted for a call. */
export const UsageReserveResponse = Schema.Struct({
  reservationId: Identifier(),
  reservedUnits: BoundedInt(0, 100_000_000),
  expiresAtMs: TimestampMs(),
}).annotate({ identifier: "UsageReserveResponse" })

/** Settle a reservation against the actual vendor usage. */
export const UsageSettleRequest = Schema.Struct({
  reservationId: Identifier(),
  actualUnits: BoundedInt(0, 100_000_000),
  vendorReported: Optional(BoundedInt(0, 100_000_000)),
}).annotate({ identifier: "UsageSettleRequest" })

/** Refund the difference of a settled reservation. */
export const UsageRefundRequest = Schema.Struct({
  reservationId: Identifier(),
  reason: ShortText(),
}).annotate({ identifier: "UsageRefundRequest" })

/** Spend and rate limits of an account. */
export const QuotaStatusResponse = Schema.Struct({
  spendLimitCents: Optional(BoundedInt(0, 100_000_000)),
  spendUsedCents: BoundedInt(0, 100_000_000),
  concurrencyLimit: BoundedInt(0, 10_000),
  requestLimitPerMinute: BoundedInt(0, 1_000_000),
  killSwitch: Schema.Boolean,
}).annotate({ identifier: "QuotaStatusResponse" })

/** Query that starts the PKCE authorization flow. */
export const AuthAuthorizeQuery = Schema.Struct({
  redirectUri: BoundedString(512),
  codeChallenge: BoundedString(128),
  codeChallengeMethod: Schema.Literal("S256"),
  state: Optional(BoundedString(256)),
}).annotate({ identifier: "AuthAuthorizeQuery" })

/** The authorization URL the browser has to open. */
export const AuthAuthorizeResponse = Schema.Struct({
  authorizationUrl: BoundedString(2048),
  state: BoundedString(256),
  codeChallenge: BoundedString(128),
}).annotate({ identifier: "AuthAuthorizeResponse" })

export const BetaTwitchRequest = Schema.Struct({
  inviteCode: Optional(BoundedString(256)),
}).annotate({ identifier: "BetaTwitchRequest" })

export const BetaDiagnostics = Schema.Struct({
  version: BoundedString(64),
  platform: BoundedString(16),
  screen: BoundedString(48),
  events: BoundedArray(BoundedString(64), 20),
}).annotate({ identifier: "BetaDiagnostics" })

export const BetaRatingFile = Schema.Struct({
  path: BoundedString(256),
  content: Schema.Array(BoundedString(65_536)).check(Schema.isMaxLength(16)),
}).annotate({ identifier: "BetaRatingFile" })

export const BetaRatingTurn = Schema.Struct({
  role: BoundedString(16),
  text: BoundedString(16_384),
}).annotate({ identifier: "BetaRatingTurn" })

export const BetaRatingCall = Schema.Struct({
  stage: BoundedString(64),
  model: Optional(BoundedString(128)),
  inputTokens: Optional(BoundedInt(0, 1000000000)),
  outputTokens: Optional(BoundedInt(0, 1000000000)),
  cachedInputTokens: Optional(BoundedInt(0, 1000000000)),
  durationMs: Optional(BoundedInt(0, 1000000000)),
  estimated: Optional(Schema.Boolean),
}).annotate({ identifier: "BetaRatingCall" })

export const BetaRatingCheck = Schema.Struct({
  kind: BoundedString(64),
  ok: Schema.Boolean,
  durationMs: Optional(BoundedInt(0, 1000000000)),
  failures: Optional(BoundedInt(0, 1000000)),
  testsOk: Optional(Schema.Boolean),
  checksOk: Optional(Schema.Boolean),
  digestMatches: Optional(Schema.Boolean),
}).annotate({ identifier: "BetaRatingCheck" })

export const BetaGoofRating = Schema.Struct({
  jobId: BoundedString(64),
  goofId: Identifier(),
  version: BoundedString(64),
  treeSha256: Sha256(),
  verdict: BoundedString(24),
  context: BoundedString(16),
  interactions: BoundedInt(1, 1000000),
  failures: BoundedInt(0, 1000000),
  request: BoundedString(16_384),
  conversation: BoundedArray(BetaRatingTurn, 128),
  approved: BoundedArray(BoundedString(4096), 64),
  source: BoundedArray(BetaRatingFile, 96),
  harness: BoundedString(96),
  isRevision: Schema.Boolean,
  contractRevision: BoundedInt(1, 1000000),
  viewerOverlay: Optional(Schema.Boolean),
  checks: BoundedArray(BetaRatingCheck, 128),
  calls: BoundedArray(BetaRatingCall, 96),
  stages: BoundedArray(BoundedString(64), 256),
  partial: Schema.Boolean,
}).annotate({ identifier: "BetaGoofRating" })

export const BetaReportRequest = Schema.Struct({
  reportId: BoundedString(36),
  kind: BoundedString(16),
  message: Optional(BoundedString(4000)),
  screenshotPng: Optional(BoundedArray(BoundedString(65_536), 43)),
  diagnostics: Optional(BetaDiagnostics),
  rating: Optional(BetaGoofRating),
}).annotate({ identifier: "BetaReportRequest" })

export const BetaReportResponse = Schema.Struct({
  reportId: BoundedString(36),
}).annotate({ identifier: "BetaReportResponse" })

/** Exchange of an authorization code for a session. */
export const AuthTokenRequest = Schema.Struct({
  code: BoundedString(512),
  codeVerifier: BoundedString(256),
  redirectUri: BoundedString(512),
}).annotate({ identifier: "AuthTokenRequest" })

/** The tokens handed out after a successful authorization. */
export const AuthTokenResponse = Schema.Struct({
  accountId: Identifier(),
  sessionToken: Sha256(),
  refreshToken: Sha256(),
  expiresAtMs: TimestampMs(),
}).annotate({ identifier: "AuthTokenResponse" })

/** A rotated session. */
export const AuthSession = Schema.Struct({
  accountId: Identifier(),
  email: Optional(BoundedString(320)),
  plan: Schema.Literals(["free", "pro"]),
  subscriptionStatus: Schema.Literals(["active", "trialing", "past_due", "canceled", "incomplete"]),
  expiresAtMs: TimestampMs(),
}).annotate({ identifier: "AuthSession" })

/** Revoke one session. */
export const SessionRevokeRequest = Schema.Struct({
  sessionId: Identifier(),
}).annotate({ identifier: "SessionRevokeRequest" })

/** Outcome of a session revocation. */
export const SessionRevokeResponse = Schema.Struct({
  revoked: Schema.Boolean,
}).annotate({ identifier: "SessionRevokeResponse" })

/** The account behind a session. */
export const AccountResponse = Schema.Struct({
  accountId: Identifier(),
  email: Optional(BoundedString(320)),
  plan: Schema.Literals(["free", "pro"]),
  subscriptionStatus: Schema.Literals(["active", "trialing", "past_due", "canceled", "incomplete"]),
}).annotate({ identifier: "AccountResponse" })

/** Start a checkout session for a plan. */
export const CheckoutSessionRequest = Schema.Struct({
  planId: BoundedString(64),
  returnUrl: BoundedString(512),
}).annotate({ identifier: "CheckoutSessionRequest" })

/** The checkout URL the browser has to open. */
export const CheckoutSessionResponse = Schema.Struct({
  url: BoundedString(2048),
  sessionId: BoundedString(128),
}).annotate({ identifier: "CheckoutSessionResponse" })

/** Start a billing portal session. */
export const PortalSessionRequest = Schema.Struct({
  returnUrl: BoundedString(512),
}).annotate({ identifier: "PortalSessionRequest" })

/** The billing portal URL the browser has to open. */
export const PortalSessionResponse = Schema.Struct({
  url: BoundedString(2048),
  sessionId: BoundedString(128),
}).annotate({ identifier: "PortalSessionResponse" })

/** Subscription state of an account. */
export const SubscriptionStatusResponse = Schema.Struct({
  plan: Schema.Literals(["free", "pro"]),
  status: Schema.Literals(["active", "trialing", "past_due", "canceled", "incomplete"]),
  currentPeriodEndMs: Optional(TimestampMs()),
  cancelAtPeriodEnd: Schema.Boolean,
}).annotate({ identifier: "SubscriptionStatusResponse" })

/** A billing webhook event. The signature is verified over the raw body. */
export const StripeWebhookData = Schema.Struct({
  object: BoundedJsonValue,
}).annotate({ identifier: "StripeWebhookData" })

export const StripeWebhook = Schema.Struct({
  id: BoundedString(128),
  type: BoundedString(128),
  created: Timestamp(),
  livemode: Schema.Boolean,
  data: StripeWebhookData,
}).annotate({ identifier: "StripeWebhook" })

/** A signed downloadable artifact. */
export const SignedArtifact = Schema.Struct({
  url: BoundedString(2048),
  digest: Sha256(),
  signature: BoundedString(256),
  sizeBytes: BoundedInt(0, 2_147_483_647),
  mediaType: BoundedString(128),
}).annotate({ identifier: "SignedArtifact" })

/** One entry of the curated library. */
export const LibraryGoofEntry = Schema.Struct({
  goofId: Identifier(),
  name: BoundedString(128),
  description: Optional(Text()),
  curatedVersion: BoundedString(32),
  artifact: SignedArtifact,
  integrations: BoundedArray(IntegrationId, 16),
  permissionsSummary: BoundedArray(PermissionGrant, 64),
  extensionDependencies: BoundedArray(ExtensionDependency, 16),
}).annotate({ identifier: "LibraryGoofEntry" })

/** The curated library index. */
export const LibraryIndex = Schema.Struct({
  releaseId: Optional(Identifier()),
  items: BoundedArray(LibraryGoofEntry, 512),
}).annotate({ identifier: "LibraryIndex" })

/** One test result of a library entry. */
export const LibraryTestResult = Schema.Struct({
  scenario: GoofScenario,
  status: Schema.Literals(["passed", "failed", "skipped"]),
  message: Optional(ShortText()),
}).annotate({ identifier: "LibraryTestResult" })

/** Operating system of an update artifact. */
export const UpdatePlatform = Schema.Literals(["linux", "windows", "macos"]).annotate({
  identifier: "UpdatePlatform",
})

/** Processor architecture of an update artifact. */
export const UpdateArch = Schema.Literals(["x64", "arm64"]).annotate({
  identifier: "UpdateArch",
})

/** Release channel of an update. */
export const UpdateChannel = Schema.Literals(["stable", "beta"]).annotate({
  identifier: "UpdateChannel",
})

/** Ask the server for a newer update. */
export const UpdateCheckRequest = Schema.Struct({
  currentSequence: BoundedInt(0, 4_102_444_800_000),
  platform: UpdatePlatform,
  arch: UpdateArch,
  channel: Optional(UpdateChannel),
}).annotate({ identifier: "UpdateCheckRequest" })

/** One downloadable update artifact. */
export const UpdateArtifact = Schema.Struct({
  platform: UpdatePlatform,
  arch: UpdateArch,
  url: BoundedString(2048),
  digest: Sha256(),
  signature: BoundedString(256),
  sizeBytes: BoundedInt(0, 2_147_483_647),
}).annotate({ identifier: "UpdateArtifact" })

/** A signed update manifest with a monotonic release sequence. */
export const UpdateManifest = Schema.Struct({
  sequence: BoundedInt(0, 4_102_444_800_000),
  releaseId: Identifier(),
  channel: UpdateChannel,
  publishedAtMs: TimestampMs(),
  artifacts: BoundedArray(UpdateArtifact, 32),
  signature: BoundedString(256),
}).annotate({ identifier: "UpdateManifest" })

/** Health of the managed server. */
export const ServerHealthResponse = Schema.Struct({
  version: BoundedString(32),
  ok: Schema.Boolean,
  killSwitch: Schema.Boolean,
}).annotate({ identifier: "ServerHealthResponse" })

/** Acknowledgement of a billing webhook. */
export const WebhookAck = Schema.Struct({
  received: Schema.Boolean,
}).annotate({ identifier: "WebhookAck" })

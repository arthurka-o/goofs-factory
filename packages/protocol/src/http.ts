/** Which service exposes an endpoint. */
export type HttpGroup = "desktop" | "server"

/** HTTP method of an endpoint. */
export type HttpMethod = "get" | "post" | "put" | "patch" | "delete"

/** Where an endpoint parameter is read from. */
export type HttpParameterLocation = "path" | "query" | "header"

/** One explicit endpoint parameter. */
export interface HttpParameter {
  readonly name: string
  readonly in: HttpParameterLocation
  readonly required: boolean
  readonly schema: string
}

/** One endpoint of the desktop loopback API or the managed server API. */
export interface HttpEndpoint {
  readonly group: HttpGroup
  readonly method: HttpMethod
  readonly path: string
  readonly operationId: string
  readonly summary: string
  readonly requestSchema?: string
  readonly querySchema?: string
  readonly responseSchema?: string
  readonly responseStatus: number
  readonly responseMediaType: string
  readonly parameters: ReadonlyArray<HttpParameter>
  readonly errorSchema?: string
}

/** Endpoints of the desktop loopback API. */
export const desktopEndpoints: ReadonlyArray<HttpEndpoint> = [
  {
    group: "desktop",
    method: "get",
    path: "/health",
    operationId: "desktop.health",
    summary: "Health of the local loopback server.",
    responseSchema: "HealthResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "desktop",
    method: "get",
    path: "/obs/{instanceId}",
    operationId: "desktop.overlayConfig",
    summary: "Configuration of one overlay page.",
    responseSchema: "OverlayPageConfig",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [
      { name: "instanceId", in: "path", required: true, schema: "OverlayPageConfig" },
    ],
  },
  {
    group: "desktop",
    method: "get",
    path: "/obs/{instanceId}/assets/{hash}",
    operationId: "desktop.overlayAsset",
    summary: "One manifest listed overlay asset.",
    responseStatus: 200,
    responseMediaType: "application/octet-stream",
    parameters: [
      { name: "instanceId", in: "path", required: true, schema: "OverlayPageConfig" },
      { name: "hash", in: "path", required: true, schema: "OverlayPageConfig" },
    ],
  },
  {
    group: "desktop",
    method: "get",
    path: "/ws/obs/{instanceId}",
    operationId: "desktop.overlaySocket",
    summary: "Instance scoped overlay websocket.",
    responseSchema: "OverlayServerMessage",
    responseStatus: 101,
    responseMediaType: "application/json",
    parameters: [
      { name: "instanceId", in: "path", required: true, schema: "OverlayPageConfig" },
    ],
  },
]

/** Endpoints of the managed server API. */
export const serverEndpoints: ReadonlyArray<HttpEndpoint> = [
  {
    group: "server",
    method: "get",
    path: "/healthz",
    operationId: "server.health",
    summary: "Health of the managed server.",
    responseSchema: "ServerHealthResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "get",
    path: "/v1/auth/authorize",
    operationId: "server.authAuthorize",
    summary: "Start the PKCE authorization flow.",
    querySchema: "AuthAuthorizeQuery",
    responseSchema: "AuthAuthorizeResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/beta/reports",
    operationId: "server.betaReport",
    summary: "Submit private beta feedback or opted-in diagnostics.",
    requestSchema: "BetaReportRequest",
    responseSchema: "BetaReportResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/beta/twitch",
    operationId: "server.betaTwitch",
    summary: "Exchange a Twitch user bearer token and optional invitation for a session.",
    requestSchema: "BetaTwitchRequest",
    responseSchema: "AuthTokenResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/auth/token",
    operationId: "server.authToken",
    summary: "Exchange an authorization code for a session.",
    requestSchema: "AuthTokenRequest",
    responseSchema: "AuthTokenResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/auth/refresh",
    operationId: "server.authRefresh",
    summary: "Rotate a refresh token.",
    requestSchema: "AuthTokenRequest",
    responseSchema: "AuthTokenResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/auth/revoke",
    operationId: "server.authRevoke",
    summary: "Revoke one session.",
    requestSchema: "SessionRevokeRequest",
    responseSchema: "SessionRevokeResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "get",
    path: "/v1/auth/session",
    operationId: "server.authSession",
    summary: "The session behind the presented token.",
    responseSchema: "AuthSession",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "get",
    path: "/v1/account",
    operationId: "server.account",
    summary: "The account behind the presented session.",
    responseSchema: "AccountResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v2/gateway/llm/complete",
    operationId: "server.nativeCompletion",
    summary: "Complete a managed conversation with paired native tool calls.",
    requestSchema: "GatewayRequest",
    responseSchema: "GatewayResult",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
    errorSchema: "GatewayError",
  },
  {
    group: "server",
    method: "post",
    path: "/v1/gateway",
    operationId: "server.gateway",
    summary: "Call the managed vendor gateway.",
    requestSchema: "GatewayRequest",
    responseSchema: "GatewayResult",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
    errorSchema: "GatewayError",
  },
  {
    group: "server",
    method: "post",
    path: "/v1/usage/reserve",
    operationId: "server.usageReserve",
    summary: "Reserve the worst case usage of a call.",
    requestSchema: "UsageReserveRequest",
    responseSchema: "UsageReserveResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/usage/settle",
    operationId: "server.usageSettle",
    summary: "Settle a reservation against the vendor usage.",
    requestSchema: "UsageSettleRequest",
    responseSchema: "UsageLedgerEntry",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/usage/refund",
    operationId: "server.usageRefund",
    summary: "Refund the difference of a settled reservation.",
    requestSchema: "UsageRefundRequest",
    responseSchema: "UsageLedgerEntry",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "get",
    path: "/v1/quota",
    operationId: "server.quota",
    summary: "Spend and rate limits of the account.",
    responseSchema: "QuotaStatusResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "get",
    path: "/v1/library",
    operationId: "server.library",
    summary: "The curated library index.",
    responseSchema: "LibraryIndex",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/updates/check",
    operationId: "server.updateCheck",
    summary: "Ask for a newer signed update manifest.",
    requestSchema: "UpdateCheckRequest",
    responseSchema: "UpdateManifest",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/billing/checkout",
    operationId: "server.billingCheckout",
    summary: "Start a checkout session for a plan.",
    requestSchema: "CheckoutSessionRequest",
    responseSchema: "CheckoutSessionResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/billing/portal",
    operationId: "server.billingPortal",
    summary: "Start a billing portal session.",
    requestSchema: "PortalSessionRequest",
    responseSchema: "PortalSessionResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "get",
    path: "/v1/billing/subscription",
    operationId: "server.billingSubscription",
    summary: "Subscription state of the account.",
    responseSchema: "SubscriptionStatusResponse",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
  {
    group: "server",
    method: "post",
    path: "/v1/billing/webhook",
    operationId: "server.billingWebhook",
    summary: "Receive a billing webhook event.",
    requestSchema: "StripeWebhook",
    responseSchema: "WebhookAck",
    responseStatus: 200,
    responseMediaType: "application/json",
    parameters: [],
  },
]

/** Every endpoint of the protocol. */
export const httpEndpoints: ReadonlyArray<HttpEndpoint> = [...desktopEndpoints, ...serverEndpoints]

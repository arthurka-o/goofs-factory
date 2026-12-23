import { Schema } from "effect"
import {
  BoundedArray,
  BoundedInt,
  BoundedString,
  Identifier,
  Optional,
  Sha256,
  ShortText,
  TimestampMs,
} from "./bounded.ts"
import { ProtocolError } from "./common.ts"
import { BoundedJsonValue, ControlSnapshot, ControlValue, SceneBatch, SceneCommand, SceneSpec, StatePublish } from "./goof.ts"

/** Health of the local loopback server. */
export const HealthResponse = Schema.Struct({
  version: BoundedString(32),
  appRelease: BoundedString(64),
  ok: Schema.Boolean,
}).annotate({ identifier: "HealthResponse" })

/** A short lived pairing code exchanged for a session ticket. */
export const PairingExchangeRequest = Schema.Struct({
  code: BoundedString(128),
}).annotate({ identifier: "PairingExchangeRequest" })

/** The ticket handed out by a successful pairing exchange. */
export const PairingExchangeResponse = Schema.Struct({
  sessionTicket: Sha256(),
  expiresAtMs: TimestampMs(),
  instanceId: Optional(Identifier()),
}).annotate({ identifier: "PairingExchangeResponse" })

/** Configuration of one overlay page. */
export const OverlayPageConfig = Schema.Struct({
  instanceId: Identifier(),
  capabilityId: BoundedString(64),
  assets: BoundedArray(BoundedString(256), 256),
  wsUrl: BoundedString(512),
}).annotate({ identifier: "OverlayPageConfig" })

/** Messages the overlay browser sends to the shell. */
export const OverlayClientMessage = Schema.TaggedUnion({
  hello: {
    ticket: Sha256(),
  },
  ack: {
    seq: BoundedInt(0, 4_102_444_800_000),
  },
  ping: {},
}).annotate({ identifier: "OverlayClientMessage" })

/** Messages the shell sends to the overlay browser. */
export const OverlayServerMessage = Schema.TaggedUnion({
  "hello.ok": {
    instanceId: Identifier(),
    seq: BoundedInt(0, 4_102_444_800_000),
  },
  "state.snapshot": {
    publish: StatePublish,
  },
  "state.publish": {
    publish: StatePublish,
  },
  "controls.snapshot": {
    snapshot: ControlSnapshot,
  },
  "scene.spec": {
    spec: SceneSpec,
  },
  "scene.command": {
    command: SceneCommand,
  },
  "scene.batch": {
    batch: SceneBatch,
  },
  "instance.status": {
    instanceId: Identifier(),
    status: Schema.Literals(["starting", "running", "paused", "stopped", "failed"]),
    detail: Optional(ShortText()),
  },
  "overlay.error": {
    error: ProtocolError,
  },
  pong: {
    seq: BoundedInt(0, 4_102_444_800_000),
  },
}).annotate({ identifier: "OverlayServerMessage" })

/** Error envelope returned by the local loopback server. */
export const LoopbackError = Schema.Struct({
  error: ProtocolError,
  requestId: Optional(BoundedString(64)),
  status: BoundedInt(400, 599),
  retryable: Schema.Boolean,
  logRef: Optional(Sha256()),
}).annotate({ identifier: "LoopbackError" })

/** Payload of the overlay websocket handshake. */
export const OverlayHandshake = Schema.Struct({
  ticket: Sha256(),
  instanceId: Identifier(),
  capabilityId: BoundedString(64),
  controls: BoundedArray(BoundedString(64), 64),
}).annotate({ identifier: "OverlayHandshake" })

/** Control values pushed to an overlay. */
export const OverlayControls = Schema.Struct({
  seq: BoundedInt(0, 4_102_444_800_000),
  values: BoundedArray(ControlValue, 64),
}).annotate({ identifier: "OverlayControls" })

/** State pushed to an overlay. */
export const OverlayState = Schema.Struct({
  seq: BoundedInt(0, 4_102_444_800_000),
  state: BoundedJsonValue,
}).annotate({ identifier: "OverlayState" })

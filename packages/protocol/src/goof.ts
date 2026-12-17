import { Schema } from "effect"
import {
  BoundedArray,
  BoundedInt,
  BoundedNumber,
  BoundedRecord,
  BoundedString,
  Identifier,
  Optional,
  RelativePath,
  Sha256,
  ShortText,
  Text,
  TimestampMs,
} from "./bounded.ts"
import {
  IntegrationId,
  PermissionAction,
  PermissionGrant,
  PermissionResource,
  UsedSurfaceFingerprint,
} from "./host.ts"

/**
 * A bounded JSON value. The recursive member carries the same identifier so the
 * generator can emit a self reference instead of an unbounded tree.
 */
const jsonValueUnion: Schema.Top = Schema.Union([
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  Schema.Finite.check(Schema.isBetween({ minimum: -1_000_000_000, maximum: 1_000_000_000 })),
  Schema.Boolean,
  Schema.Null,
  Schema.Array(
    Schema.suspend(() => jsonValueUnion).annotate({ identifier: "BoundedJsonValue" }),
  ).check(Schema.isMaxLength(32)),
  Schema.Record(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
    Schema.suspend(() => jsonValueUnion).annotate({ identifier: "BoundedJsonValue" }),
  ).check(Schema.isMaxProperties(64)),
])

/** Any JSON value inside the bounded state envelope. */
export const BoundedJsonValue = jsonValueUnion.annotate({ identifier: "BoundedJsonValue" })

/** Exported state contract of a goof. */
export const StateContract = Schema.Struct({
  contractId: Identifier(),
  fingerprint: Sha256(),
  schemaFile: RelativePath(),
  initialStateFile: Optional(RelativePath()),
  schema: BoundedJsonValue,
}).annotate({ identifier: "StateContract" })

/** Immutable state snapshot handed to a renderer. */
export const StateSnapshot = Schema.Struct({
  instanceId: Identifier(),
  seq: BoundedInt(0, 4_102_444_800_000),
  contractFingerprint: Sha256(),
  state: BoundedJsonValue,
}).annotate({ identifier: "StateSnapshot" })

/** State update published by a running instance. */
export const StatePublish = Schema.Struct({
  instanceId: Identifier(),
  seq: BoundedInt(0, 4_102_444_800_000),
  contractFingerprint: Sha256(),
  state: BoundedJsonValue,
}).annotate({ identifier: "StatePublish" })

/** Result of comparing two state contracts. */
export const StateCompatibility = Schema.Struct({
  compatible: Schema.Boolean,
  optionalAdditions: BoundedArray(ShortText(), 64),
  resetReasons: BoundedArray(ShortText(), 64),
  lossPreview: Optional(BoundedJsonValue),
}).annotate({ identifier: "StateCompatibility" })

/** Kind of a declared control. */
export const ControlKind = Schema.Literals(["slider", "toggle", "select", "button", "text"]).annotate({
  identifier: "ControlKind",
})

/** Value carried by a control. */
export const ControlValue = Schema.TaggedUnion({
  text: { value: BoundedString(4096) },
  number: { value: BoundedNumber(-1_000_000_000_000, 1_000_000_000_000) },
  boolean: { value: Schema.Boolean },
  choice: { value: BoundedString(128) },
}).annotate({ identifier: "ControlValue" })

/** One declared control of a goof. */
export const ControlDef = Schema.Struct({
  id: Identifier(),
  label: Optional(ShortText()),
  kind: ControlKind,
  default: Optional(ControlValue),
  min: Optional(BoundedNumber(-1_000_000_000_000, 1_000_000_000_000)),
  max: Optional(BoundedNumber(-1_000_000_000_000, 1_000_000_000_000)),
  step: Optional(BoundedNumber(-1_000_000_000_000, 1_000_000_000_000)),
  options: Optional(BoundedArray(ShortText(), 64)),
  group: Optional(ShortText()),
}).annotate({ identifier: "ControlDef" })

/** The controls a goof exposes. */
export const ControlsContract = Schema.Struct({
  controls: BoundedArray(ControlDef, 64),
}).annotate({ identifier: "ControlsContract" })

/** A control value sent to a running instance. */
export const ControlUpdate = Schema.Struct({
  instanceId: Identifier(),
  controlId: Identifier(),
  value: ControlValue,
}).annotate({ identifier: "ControlUpdate" })

/** Current control values of an instance. */
export const ControlSnapshot = Schema.Struct({
  instanceId: Identifier(),
  seq: BoundedInt(0, 4_102_444_800_000),
  values: BoundedRecord(Identifier(), ControlValue, 64),
}).annotate({ identifier: "ControlSnapshot" })

/** One declarative panel node kind. */
export const PanelNodeKind = Schema.Literals([
  "ui.screen",
  "ui.row",
  "ui.column",
  "ui.stack",
  "ui.card",
  "ui.text",
  "ui.stat",
  "ui.button",
  "ui.toggle",
  "ui.slider",
  "ui.select",
  "ui.input",
  "ui.badge",
  "ui.divider",
  "ui.spacer",
  "ui.scroll",
  "ui.tabs",
  "ui.list",
]).annotate({ identifier: "PanelNodeKind" })

/** Property bound to a state path. */
export const PanelPropBind = Schema.Struct({
  $bind: BoundedString(128),
}).annotate({ identifier: "PanelPropBind" })

/** Property bound to a panel action. */
export const PanelPropAction = Schema.Struct({
  $action: BoundedString(128),
}).annotate({ identifier: "PanelPropAction" })

/** Any value a panel property may hold. */
export const PanelPropValue = Schema.Union([
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  Schema.Finite.check(Schema.isBetween({ minimum: -1_000_000_000_000, maximum: 1_000_000_000_000 })),
  Schema.Boolean,
  PanelPropBind,
  PanelPropAction,
]).annotate({ identifier: "PanelPropValue" })

/** Optional binding of a panel node to state or an action. */
export const PanelBinding = Schema.Struct({
  statePath: Optional(BoundedString(128)),
  actionId: Optional(BoundedString(128)),
}).annotate({ identifier: "PanelBinding" })

/** One node of a declarative panel tree. */
export const PanelUiNode = Schema.Struct({
  id: Identifier(),
  kind: PanelNodeKind,
  props: BoundedRecord(ShortText(), PanelPropValue, 32),
  children: BoundedArray(Identifier(), 64),
  binding: Optional(PanelBinding),
}).annotate({ identifier: "PanelUiNode" })

/** Flat, id referenced panel tree. */
export const PanelTree = Schema.Struct({
  rootId: Identifier(),
  nodes: BoundedArray(PanelUiNode, 512),
}).annotate({ identifier: "PanelTree" })

/** An action emitted by a panel. */
export const PanelAction = Schema.Struct({
  panelId: Identifier(),
  actionId: Identifier(),
  payload: Optional(BoundedJsonValue),
}).annotate({ identifier: "PanelAction" })

/** Compiled panel manifest. */
export const PanelManifest = Schema.Struct({
  panelId: Identifier(),
  treeFingerprint: Sha256(),
  capabilities: BoundedArray(PermissionGrant, 64),
  tree: PanelTree,
}).annotate({ identifier: "PanelManifest" })

/** One command of a scene. */
export const SceneCommand = Schema.TaggedUnion({
  "scene.spawn": {
    id: Identifier(),
    kind: BoundedString(64),
    x: BoundedNumber(-100_000, 100_000),
    y: BoundedNumber(-100_000, 100_000),
    rotation: Optional(BoundedNumber(-10_000, 10_000)),
    scale: Optional(BoundedNumber(0, 10_000)),
  },
  "scene.update": {
    id: Identifier(),
    x: Optional(BoundedNumber(-100_000, 100_000)),
    y: Optional(BoundedNumber(-100_000, 100_000)),
    rotation: Optional(BoundedNumber(-10_000, 10_000)),
    scale: Optional(BoundedNumber(0, 10_000)),
  },
  "scene.remove": {
    id: Identifier(),
  },
  "scene.clear": {},
  "scene.camera": {
    x: BoundedNumber(-100_000, 100_000),
    y: BoundedNumber(-100_000, 100_000),
    zoom: BoundedNumber(0.01, 100),
  },
  "scene.effect": {
    recipe: BoundedString(64),
    seed: BoundedInt(0, 2_147_483_647),
  },
}).annotate({ identifier: "SceneCommand" })

/** Description of a scene. */
export const SceneSpec = Schema.Struct({
  sceneId: Identifier(),
  fingerprint: Sha256(),
  capacity: BoundedInt(1, 1_000_000),
  qualityTiers: BoundedArray(BoundedString(32), 8),
  initial: BoundedArray(SceneCommand, 256),
}).annotate({ identifier: "SceneSpec" })

/** Operation of a scene batch. */
export const SceneBatchOp = Schema.Literals(["upsert", "update", "remove", "clear"]).annotate({
  identifier: "SceneBatchOp",
})

/** Header of a typed array scene batch. The payload travels as binary data. */
export const SceneBatch = Schema.Struct({
  sceneId: Identifier(),
  frame: BoundedInt(0, 4_102_444_800_000),
  op: SceneBatchOp,
  count: BoundedInt(0, 1_000_000),
  stride: BoundedInt(1, 64),
  attributes: BoundedArray(BoundedString(32), 32),
  byteLength: BoundedInt(0, 268_435_456),
}).annotate({ identifier: "SceneBatch" })

/** Deterministic render summary used by tests. */
export const SceneSummary = Schema.Struct({
  hash: Sha256(),
  counts: BoundedRecord(ShortText(), BoundedInt(0, 1_000_000), 32),
  frame: BoundedInt(0, 4_102_444_800_000),
}).annotate({ identifier: "SceneSummary" })

/** Manifest of a compiled view bundle. */
export const ViewManifest = Schema.Struct({
  entry: RelativePath(),
  bundleDigest: Sha256(),
  componentExports: BoundedArray(BoundedString(128), 64),
  propSchemaRef: BoundedString(256),
}).annotate({ identifier: "ViewManifest" })

/** Envelope exchanged between the overlay shell and a view iframe. */
export const ViewMessage = Schema.TaggedUnion({
  hello: {
    protocolVersion: BoundedInt(1, 1_000),
    instanceId: Identifier(),
  },
  ready: {
    manifest: ViewManifest,
  },
  state: {
    seq: BoundedInt(0, 4_102_444_800_000),
    state: BoundedJsonValue,
  },
  controls: {
    seq: BoundedInt(0, 4_102_444_800_000),
    values: BoundedRecord(Identifier(), ControlValue, 64),
  },
  resize: {
    width: BoundedInt(0, 65_535),
    height: BoundedInt(0, 65_535),
    devicePixelRatio: Optional(BoundedNumber(0.1, 10)),
  },
  error: {
    code: BoundedString(64),
    message: BoundedString(512),
  },
  audio: {
    action: Schema.Literals(["play", "stop"]),
    source: Optional(BoundedString(256)),
    volume: Optional(BoundedNumber(0, 1)),
  },
  "scene.mount": {
    sceneId: Identifier(),
  },
  "scene.spec": {
    spec: SceneSpec,
  },
  "scene.batch": {
    batch: SceneBatch,
  },
  "scene.summary": {
    summary: SceneSummary,
  },
}).annotate({ identifier: "ViewMessage" })

/** Reference to a stored checkpoint. */
export const CheckpointRef = Schema.Struct({
  instanceId: Identifier(),
  checkpointId: Identifier(),
  seq: BoundedInt(0, 4_102_444_800_000),
  contractFingerprint: Sha256(),
  createdAtMs: TimestampMs(),
  byteLength: BoundedInt(0, 268_435_456),
  digest: Sha256(),
}).annotate({ identifier: "CheckpointRef" })

/** Extension pack a goof depends on. */
export const ExtensionDependency = Schema.Struct({
  id: Identifier(),
  version: BoundedString(32),
  treeSha256: Sha256(),
}).annotate({ identifier: "ExtensionDependency" })

/** One scenario of a goof. */
export const GoofScenario = Schema.Struct({
  id: Identifier(),
  title: Optional(ShortText()),
  testDigest: Sha256(),
}).annotate({ identifier: "GoofScenario" })

/** Where a goof came from. */
export const GoofProvenance = Schema.Struct({
  kind: Schema.Literals(["local", "curated", "imported", "generated"]),
  source: Optional(ShortText()),
  generator: Optional(ShortText()),
}).annotate({ identifier: "GoofProvenance" })

/** Fingerprints of the artifacts of a goof. */
export const GoofFingerprints = Schema.Struct({
  treeSha256: Sha256(),
  stateContractSha256: Optional(Sha256()),
  panelTreeSha256: Optional(Sha256()),
  viewBundleSha256: Optional(Sha256()),
}).annotate({ identifier: "GoofFingerprints" })

/** Manifest of a goof workspace. */
export const GoofManifest = Schema.Struct({
  id: Identifier(),
  name: BoundedString(128),
  description: Optional(Text()),
  version: BoundedString(32),
  author: Optional(ShortText()),
  license: BoundedString(64),
  provenance: Optional(GoofProvenance),
  entryFile: RelativePath(),
  stateFile: Optional(RelativePath()),
  controlsFile: Optional(RelativePath()),
  viewFile: Optional(RelativePath()),
  panelFile: Optional(RelativePath()),
  sceneSpecFiles: BoundedArray(RelativePath(), 16),
  specFiles: BoundedArray(RelativePath(), 32),
  permissions: BoundedArray(PermissionGrant, 64),
  integrations: BoundedArray(IntegrationId, 16),
  extensionDependencies: BoundedArray(ExtensionDependency, 16),
  usedSurface: UsedSurfaceFingerprint,
  fingerprints: GoofFingerprints,
  scenarios: BoundedArray(GoofScenario, 64),
}).annotate({ identifier: "GoofManifest" })

/** A permission the runtime asks the user for. */
export const PermissionRequest = Schema.Struct({
  requestId: Identifier(),
  instanceId: Optional(Identifier()),
  action: PermissionAction,
  resource: PermissionResource,
  reason: Optional(Text()),
}).annotate({ identifier: "PermissionRequest" })

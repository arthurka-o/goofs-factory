import { Schema } from "effect"
import {
  BoundedArray,
  BoundedInt,
  BoundedString,
  Identifier,
  Optional,
  RelativePath,
  Sha256,
  ShortText,
  Text,
  TimestampMs,
} from "./bounded.ts"
import { SignatureStatus } from "./common.ts"
import { GoofApi, ExtensionDependency, GoofProvenance, GoofScenario, StateContract } from "./goof.ts"
import { IntegrationId, PermissionGrant, UsedSurfaceFingerprint } from "./host.ts"

/** One file inside a `.goof` package. */
export const GoofPackageFile = Schema.Struct({
  path: RelativePath(),
  digest: Sha256(),
  sizeBytes: BoundedInt(0, 2_147_483_647),
}).annotate({ identifier: "GoofPackageFile" })

/** The manifest stored as `manifest.json` inside a `.goof` package. */
export const GoofPackageManifest = Schema.Struct({
  format: Schema.Literal("goof"),
  goofApi: GoofApi,
  id: Identifier(),
  name: BoundedString(128),
  description: Optional(Text()),
  license: BoundedString(64),
  provenance: Optional(GoofProvenance),
  files: BoundedArray(GoofPackageFile, 4096),
  scenarios: BoundedArray(GoofScenario, 64),
  stateContract: StateContract,
  controlsContractFile: Optional(RelativePath()),
  viewFile: RelativePath(),
  panelFile: Optional(RelativePath()),
  sceneSpecs: BoundedArray(RelativePath(), 16),
  assets: BoundedArray(GoofPackageFile, 4096),
  integrations: BoundedArray(IntegrationId, 16),
  permissions: BoundedArray(PermissionGrant, 64),
  usedSurface: UsedSurfaceFingerprint,
  extensionDependencies: BoundedArray(ExtensionDependency, 16),
}).annotate({ identifier: "GoofPackageManifest" })

/** One scenario test of an imported package. */
export const GoofPackageTest = Schema.Struct({
  scenario: GoofScenario,
  status: Schema.Literals(["passed", "failed", "skipped"]),
  message: Optional(ShortText()),
}).annotate({ identifier: "GoofPackageTest" })

/** What the user sees before a package is installed. */
export const GoofImportPreview = Schema.Struct({
  packageDigest: Sha256(),
  manifest: GoofPackageManifest,
  signatureStatus: SignatureStatus,
  tests: BoundedArray(GoofPackageTest, 64),
  requiredPermissions: BoundedArray(PermissionGrant, 64),
  warnings: BoundedArray(ShortText(), 64),
}).annotate({ identifier: "GoofImportPreview" })

/** What the user chose for an imported package. */
export const GoofImportDecision = Schema.Literals([
  "install_disabled",
  "install_enabled",
  "replace_archive",
  "keep_both",
  "fork",
  "decline",
]).annotate({ identifier: "GoofImportDecision" })

/** Consent granted for one package digest. */
export const GoofConsentRecord = Schema.Struct({
  goofId: Identifier(),
  packageDigest: Sha256(),
  treeSha256: Sha256(),
  capabilities: BoundedArray(PermissionGrant, 64),
  acceptedAtMs: TimestampMs(),
  signatureStatus: SignatureStatus,
}).annotate({ identifier: "GoofConsentRecord" })

/** What changed between the consented and the offered package. */
export const GoofConsentChange = Schema.Literals(["bytes", "capabilities"]).annotate({
  identifier: "GoofConsentChange",
})

/** Whether a package needs a new consent. */
export const GoofConsentCheck = Schema.Struct({
  needsConsent: Schema.Boolean,
  changes: BoundedArray(GoofConsentChange, 8),
}).annotate({ identifier: "GoofConsentCheck" })

/** Kind of an extension pack. */
export const ExtensionPackKind = Schema.Literals(["data", "overlay-components", "rune-panel"]).annotate({
  identifier: "ExtensionPackKind",
})

/** One entry of an extension pack. */
export const ExtensionPackEntry = Schema.Struct({
  id: Identifier(),
  path: RelativePath(),
  digest: Sha256(),
  sizeBytes: BoundedInt(0, 2_147_483_647),
}).annotate({ identifier: "ExtensionPackEntry" })

/** Manifest of a local extension pack. */
export const ExtensionPackManifest = Schema.Struct({
  api: Schema.Literal(1),
  id: Identifier(),
  version: BoundedString(32),
  treeSha256: Sha256(),
  kind: ExtensionPackKind,
  capabilities: BoundedArray(PermissionGrant, 64),
  entries: BoundedArray(ExtensionPackEntry, 4096),
}).annotate({ identifier: "ExtensionPackManifest" })

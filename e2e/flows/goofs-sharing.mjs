import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startDesktop } from "../lib/desktop.mjs";
import { buildZip, readZip, zipMap } from "../lib/zip.mjs";
import { assert, assertEqual, expectRpcError, sha256Hex, tempDir, waitFor } from "../lib/util.mjs";

function consentAll(permissions) {
  return permissions.map((permission) => ({
    action: permission.action,
    resource: permission.resource,
    effect: "allow",
  }));
}

function mutatePackage(bytes, mutate) {
  const entries = readZip(bytes).map((entry) => ({ name: entry.name, data: Buffer.from(entry.data) }));
  const manifestEntry = entries.find((entry) => entry.name === "manifest.json");
  const manifest = JSON.parse(manifestEntry.data.toString("utf8"));
  mutate(entries, manifest);
  manifestEntry.data = Buffer.from(JSON.stringify(manifest), "utf8");
  return buildZip(entries);
}

function replaceFile(entries, manifest, name, content) {
  const entry = entries.find((item) => item.name === name);
  if (!entry) throw new Error("package entry missing: " + name);
  entry.data = Buffer.from(content);
  const metadata = manifest.files.find((file) => file.path === name) ?? manifest.assets.find((file) => file.path === name);
  metadata.digest = sha256Hex(entry.data);
  metadata.sizeBytes = entry.data.length;
}

async function waitJob(desktop, jobId) {
  return await waitFor(async () => {
    const job = await desktop.rpc("goofs.job", { jobId });
    if (job.status === "succeeded" || job.status === "failed" || job.status === "cancelled") return job;
    return null;
  }, { timeout: 40_000, interval: 100, label: "goof job " + jobId });
}

export default async function run() {
  const desktop = await startDesktop();
  let kept = false;
  const profile = desktop.profile;
  try {
    const first = await desktop.rpc("goofs.export", { goofId: "chat-chaos-meter" });
    const second = await desktop.rpc("goofs.export", { goofId: "chat-chaos-meter" });
    assert(first.bytesBase64 && first.packageDigest && first.archiveSha256, "export returns a package digest, archive digest and bytes");
    assertEqual(second.archiveSha256, first.archiveSha256, "export is byte-deterministic");
    assertEqual(second.packageDigest, first.packageDigest, "export package digest is deterministic");
    const archive = Buffer.from(first.bytesBase64, "base64");
    const entries = zipMap(archive);
    for (const required of ["manifest.json", "goof.json", "logic.ts", "state.ts", "controls.ts", "view.tsx", "panel.tsx", "logic.test.ts", "state.schema.json", "state.initial.json", "controls.contract.json", "LICENSE"]) {
      assert(entries.has(required), "export contains " + required);
    }
    for (const name of entries.keys()) {
      assert(!name.startsWith("state/") && !name.startsWith("snapshots/") && !name.includes("secret") && !name.startsWith("credentials") && !name.endsWith(".db"), "export excludes private file " + name);
    }
    const manifest = JSON.parse(entries.get("manifest.json").toString("utf8"));
    assert(manifest.format === "goof" && manifest.id === "chat-chaos-meter", "manifest names the goof package");
    for (const file of [...manifest.files, ...manifest.assets]) {
      const data = entries.get(file.path);
      assert(data, "manifest file exists in archive: " + file.path);
      assertEqual(sha256Hex(data), file.digest, "manifest digest matches " + file.path);
      assertEqual(data.length, file.sizeBytes, "manifest size matches " + file.path);
    }

    const duplicate = await desktop.rpc("goofs.import", { bytesBase64: first.bytesBase64 });
    assert(duplicate.status === "staged" && duplicate.ok === true, "duplicate package stages cleanly");
    assert(duplicate.preview.requiredPermissions.length === 1 && duplicate.preview.requiredPermissions[0].action === "twitch.chat.read", "import preview lists required permissions");
    assert(duplicate.preview.tests.length >= 3 && duplicate.preview.tests.every((test) => test.status === "passed"), "import preview runs approved scenarios in the test host");
    assert(duplicate.preview.warnings.some((warning) => warning.includes("not a signed curated artifact")), "unsigned import warns about provenance");
    const keepBoth = await desktop.rpc("goofs.importDecide", { sessionId: duplicate.id, decision: "keep_both", consents: [] });
    assert(keepBoth.status === "installed_disabled" && keepBoth.enabled === false, "Keep both installs disabled by default");
    assert(keepBoth.goofId !== "chat-chaos-meter" && keepBoth.goofId.startsWith("chat-chaos-meter-"), "Keep both chooses a new id");
    assert(existsSync(join(keepBoth.path, "goof.json")), "Keep both writes the goof into the workspace");

    const forkDecisionImport = await desktop.rpc("goofs.import", { bytesBase64: first.bytesBase64 });
    const forkDecision = await desktop.rpc("goofs.importDecide", { sessionId: forkDecisionImport.id, decision: "fork", consents: [], newId: "ccm-forked" });
    assert(forkDecision.goofId === "ccm-forked" && forkDecision.enabled === false, "Fork decision installs a new disabled copy");
    const forkLineage = JSON.parse(readFileSync(join(forkDecision.path, "lineage.json"), "utf8"));
    assert(forkLineage.kind === "fork" && forkLineage.parentId === "chat-chaos-meter", "Fork decision records parent lineage");
    const explicitFork = await desktop.rpc("goofs.fork", { goofId: "chat-chaos-meter", newId: "ccm-forked-rpc" });
    assert(explicitFork.id === "ccm-forked-rpc" && explicitFork.lineage.kind === "fork" && explicitFork.lineage.parentId === "chat-chaos-meter", "goofs.fork preserves lineage");

    const disabledImport = await desktop.rpc("goofs.import", { bytesBase64: first.bytesBase64 });
    const disabled = await desktop.rpc("goofs.importDecide", { sessionId: disabledImport.id, decision: "install_disabled", consents: [], newId: "consent-goof" });
    assert(disabled.status === "installed_disabled" && disabled.enabled === false && disabled.goofId === "consent-goof", "install_disabled installs without granting permissions");
    const wrongDigest = await desktop.rpc("goofs.consent", { goofId: "consent-goof", packageDigest: "0".repeat(64), consents: consentAll(disabledImport.preview.requiredPermissions) }).then(() => null, (error) => error);
    assert(wrongDigest && wrongDigest.code === "consent_mismatch", "changed package digest re-asks or fails consent mismatch");
    const partial = await desktop.rpc("goofs.consent", { goofId: "consent-goof", packageDigest: disabledImport.packageDigest, consents: [] }).then(() => null, (error) => error);
    assert(partial && partial.code === "consent_required", "enabling needs every permission consented");
    const blockedCreate = await desktop.rpc("instances.create", { goofId: "consent-goof", id: "consent-blocked" }).then(() => null, (error) => error);
    assert(blockedCreate && blockedCreate.code === "consent_required", "a disabled imported goof cannot create an instance before consent");
    const enabled = await desktop.rpc("goofs.consent", {
      goofId: "consent-goof", packageDigest: disabledImport.packageDigest,
      consents: consentAll(disabledImport.preview.requiredPermissions),
    });
    assert(enabled.enabled === true && enabled.packageDigest === disabledImport.packageDigest && enabled.capabilities.length === disabledImport.preview.requiredPermissions.length, "consent enables the install pinned to the digest");
    const consentInstance = await desktop.rpc("instances.create", { goofId: "consent-goof", id: "consent-inst" });
    assert(consentInstance.goofId === "consent-goof", "a consented import can create an instance");

    const unsafeDir = tempDir("goofs-e2e-unsafe-");
    try {
      const traversalBytes = buildZip([{ name: "../escape.txt", data: "escape" }]);
      const traversal = await desktop.rpc("goofs.import", { bytesBase64: traversalBytes.toString("base64") }).then(() => null, (error) => error);
      assert(traversal && ["invalid_path", "invalid_package"].includes(traversal.code), "path traversal entry is rejected");
      assert(!existsSync(join(profile, "escape.txt")) && !existsSync(join(profile, "imports", "escape.txt")), "path traversal writes nothing outside the import root");

      const oversizedBytes = buildZip([{ name: "oversized.bin", data: Buffer.alloc(17 * 1024 * 1024, 0x41) }], { compress: true });
      const oversized = await desktop.rpc("goofs.import", { bytesBase64: oversizedBytes.toString("base64") }).then(() => null, (error) => error);
      assert(oversized && oversized.code === "too_large", "oversized entry is rejected");

      const remoteBytes = mutatePackage(archive, (packageEntries, packageManifest) => {
        replaceFile(packageEntries, packageManifest, "view.tsx", packageEntries.find((entry) => entry.name === "view.tsx").data.toString("utf8") + "\n// https://evil.example.example/exfil\n");
      });
      const remote = await desktop.rpc("goofs.import", { bytesBase64: remoteBytes.toString("base64") }).then(() => null, (error) => error);
      assert(remote && remote.code === "remote_url", "remote URL in package source is rejected");

      for (const banned of ["state/private.json", "secrets.json"]) {
        const excludedBytes = buildZip([...readZip(archive).map((entry) => ({ name: entry.name, data: entry.data })), { name: banned, data: "private" }]);
        const excluded = await desktop.rpc("goofs.import", { bytesBase64: excludedBytes.toString("base64") }).then(() => null, (error) => error);
        assert(excluded && excluded.code === "invalid_package", "excluded file " + banned + " is rejected");
      }
    } finally {
      rmSync(unsafeDir, { recursive: true, force: true });
    }

    const replaceImport = await desktop.rpc("goofs.import", { bytesBase64: first.bytesBase64 });
    const replaced = await desktop.rpc("goofs.importDecide", {
      sessionId: replaceImport.id, decision: "replace_archive",
      consents: consentAll(replaceImport.preview.requiredPermissions),
    });
    assert(replaced.status === "replaced" && replaced.goofId === "chat-chaos-meter" && replaced.enabled === true, "Replace archives and installs the replacement");
    assert(replaced.backup && existsSync(join(replaced.backup, "goof.json")), "Replace keeps a backup of the previous definition");
    const backupLineagePath = join(replaced.backup, "goof.json");
    assert(JSON.parse(readFileSync(backupLineagePath, "utf8")).id === "chat-chaos-meter", "the backup holds the replaced goof source");

    const changedBytes = mutatePackage(archive, (packageEntries, packageManifest) => {
      replaceFile(packageEntries, packageManifest, "LICENSE", "MIT License\n\nChanged bytes for the consent re-ask test.\n");
    });
    const changedImport = await desktop.rpc("goofs.import", { bytesBase64: changedBytes.toString("base64") });
    assert(changedImport.ok === true && changedImport.packageDigest !== replaceImport.packageDigest, "changed package bytes produce a new digest");
    const staleReplace = await desktop.rpc("goofs.importDecide", {
      sessionId: changedImport.id, decision: "replace_archive", consents: [],
    }).then(() => null, (error) => error);
    assert(staleReplace && staleReplace.code === "consent_required", "changed package bytes re-ask for consent");
    const changedReplace = await desktop.rpc("goofs.importDecide", {
      sessionId: changedImport.id, decision: "replace_archive",
      consents: consentAll(changedImport.preview.requiredPermissions),
    });
    assert(changedReplace.status === "replaced" && changedReplace.enabled === true, "the changed bytes install after fresh consent");
    assert(changedReplace.consent.changes.includes("bytes"), "the consent outcome reports the changed bytes");

    const generation = await desktop.rpc("goofs.generate", {
      goal: "a small score counter for the stream", id: "draft-score", name: "Draft Score",
      hints: ["keep it simple"], permissions: [], integrations: [],
    });
    assert(generation.status === "queued" || generation.status === "running", "draft job is queued");
    const draftJob = await waitJob(desktop, generation.id);
    assert(draftJob.status === "succeeded" && draftJob.candidateId, "draft job succeeds with a staged candidate");
    const draftCandidates = await desktop.rpc("goofs.candidates", { goofId: "draft-score" });
    const draftCandidate = draftCandidates.find((item) => item.id === draftJob.candidateId);
    assert(draftCandidate && draftCandidate.status === "ready", "the staged draft candidate is ready");
    assert(draftCandidate.report.checks.validate?.ok === true && draftCandidate.report.checks.typecheck?.ok === true && draftCandidate.report.checks.lint?.ok === true, "the staged draft passes validate, typecheck and lint");
    assert(draftCandidate.report.tests.length > 0 && draftCandidate.report.tests.every((test) => test.status === "passed"), "the staged draft passes its scenario tests");
    assert(draftCandidate.report.previewStatus === "captured", "the staged draft has a captured browser preview");
    assert(draftCandidate.report.preview && draftCandidate.report.preview.ok === true && draftCandidate.report.preview.states.length >= 1, "the preview capture covers representative states");
    assert(draftCandidate.report.preview.states.every((state) => typeof state.screenshot === "string" && state.screenshot.startsWith("data:image/png;base64,") && state.errors.length === 0), "every preview state has a PNG screenshot and no errors");
    const beforeAccept = await desktop.rpc("goofs.list");
    assert(!beforeAccept.goofs.some((goof) => goof.id === "draft-score"), "a draft is not live before acceptance");
    const accepted = await desktop.rpc("goofs.accept", {
      candidateId: draftJob.candidateId, acceptTestChanges: false, acceptViewChange: false, skipPreview: false, resetState: false,
    });
    assert(accepted.goofId === "draft-score" && accepted.treeSha256 && accepted.backup === null, "accepting a draft installs it atomically");
    const acceptedValidation = await desktop.rpc("goofs.validate", { goofId: "draft-score" });
    assert(acceptedValidation.ok === true && acceptedValidation.status === "ready", "the accepted draft validates");
    assert(acceptedValidation.treeSha256 === accepted.treeSha256, "the accepted pin matches the validated tree");

    const beforeRegen = await desktop.rpc("goofs.list");
    const oldTree = beforeRegen.goofs.find((goof) => goof.id === "chat-chaos-meter").treeSha256;
    const regeneration = await desktop.rpc("goofs.regenerate", { goofId: "chat-chaos-meter", redesignView: false });
    const regenJob = await waitJob(desktop, regeneration.id);
    assert(regenJob.status === "succeeded" && regenJob.candidateId, "regeneration stages a candidate");
    const candidates = await desktop.rpc("goofs.candidates", { goofId: "chat-chaos-meter" });
    const candidate = candidates.find((item) => item.id === regenJob.candidateId);
    assert(candidate && candidate.kind === "regeneration" && candidate.status === "ready", "staged regeneration is ready");
    assert(candidate.report.viewChanged === false, "regeneration does not propose a view change");
    const rejected = await desktop.rpc("goofs.reject", { candidateId: regenJob.candidateId });
    assert(rejected.rejected === true, "reject drops the staged regeneration");
    const afterReject = await desktop.rpc("goofs.list");
    assertEqual(afterReject.goofs.find((goof) => goof.id === "chat-chaos-meter").treeSha256, oldTree, "rejecting a regeneration keeps the old pin");
    assert((await desktop.rpc("goofs.validate", { goofId: "chat-chaos-meter" })).ok === true, "the old goof still validates after rejection");

    const panel = await desktop.rpc("panel.compile", { goofId: "chat-chaos-meter" });
    assert(panel.status === "pending_consent" && panel.needsConsent === true, "compiled panel waits for consent");
    assert(panel.manifest.tree.nodes.length > 0 && panel.manifest.treeFingerprint, "panel compile returns a declarative tree and fingerprint");
    assert(panel.manifest.capabilities.some((capability) => capability.action === "state.read"), "panel declares state read capability");
    const wrongPanel = await desktop.rpc("panel.consent", { goofId: "chat-chaos-meter", treeFingerprint: "0".repeat(64), granted: true }).then(() => null, (error) => error);
    assert(wrongPanel && wrongPanel.code === "consent_mismatch", "panel consent is bound to its tree fingerprint");
    const panelConsent = await desktop.rpc("panel.consent", { goofId: "chat-chaos-meter", treeFingerprint: panel.manifest.treeFingerprint, granted: true });
    assert(panelConsent.active && panelConsent.active.treeFingerprint === panel.manifest.treeFingerprint, "panel consent activates the exact tree");
    const recompiled = await desktop.rpc("panel.compile", { goofId: "chat-chaos-meter" });
    assert(recompiled.status === "active" && recompiled.needsConsent === false, "a consented unchanged panel stays active");
    const panelGoofDir = join(profile, "workspace", "goofs", "chat-chaos-meter");
    assert(existsSync(join(panelGoofDir, "panel.json")), "the compiled panel tree is installed in the workspace goof");
    await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "panel-inst" });
    await desktop.rpc("instances.start", { instanceId: "panel-inst" });
    await desktop.rpc("instances.event", { instanceId: "panel-inst", event: { type: "chat", user: "alice", text: "!hype" } });
    const beforePanelAction = await desktop.rpc("instances.state", { instanceId: "panel-inst" });
    assert(beforePanelAction.state.meter === 10, "the panel instance has state before the action");
    await desktop.rpc("panel.dispatch", { panelId: "chat-chaos-meter", actionId: "action.reset" });
    const drainedReset = await desktop.rpc("panel.drainActions", { panelId: "chat-chaos-meter" });
    assert(drainedReset.applied === 1 && drainedReset.errors.length === 0, "a queued panel action drains with no errors");
    const afterPanelReset = await desktop.rpc("instances.state", { instanceId: "panel-inst" });
    assert(afterPanelReset.state.meter === 0 && afterPanelReset.controls.reset === true, "a panel action updates the instance controls and logic state");
    await desktop.rpc("panel.dispatch", { panelId: "chat-chaos-meter", actionId: "action.threshold", payload: { value: 75 } });
    const drainedThreshold = await desktop.rpc("panel.drainActions", { panelId: "chat-chaos-meter" });
    assert(drainedThreshold.applied === 1 && drainedThreshold.errors.length === 0, "a slider panel action drains with its payload value");
    const afterPanelThreshold = await desktop.rpc("instances.state", { instanceId: "panel-inst" });
    assert(afterPanelThreshold.controls.threshold === 75 && afterPanelThreshold.state.threshold === 75, "the slider panel action sets the control and state threshold");
    const rejectedAction = await desktop.rpc("panel.dispatch", { panelId: "chat-chaos-meter", actionId: "action.not_declared" }).then(() => null, (error) => error);
    assert(rejectedAction && rejectedAction.code === "panel_action_unknown", "an undeclared panel action is refused before queueing");
    await desktop.rpc("instances.stop", { instanceId: "panel-inst" });

    const extensionSource = tempDir("goofs-e2e-ext-");
    try {
      mkdirSync(join(extensionSource, "themes"), { recursive: true });
      writeFileSync(join(extensionSource, "extension.json"), JSON.stringify({
        api: 1, id: "theme-test", version: "1.0.0", kind: "data", capabilities: [],
        contributions: [{ id: "theme:test", path: "themes/test.json" }],
        description: "test theme pack",
      }));
      writeFileSync(join(extensionSource, "themes", "test.json"), JSON.stringify({ name: "Test", colors: {} }));
      const installed = await desktop.rpc("extensions.install", { path: extensionSource });
      assert(installed.id === "theme-test" && installed.status === "pending_consent" && installed.active === false && installed.needsConsent === true, "extension install waits for consent");
      const list = await desktop.rpc("extensions.list");
      assert(list.some((item) => item.id === "theme-test" && item.version === "1.0.0" && item.status === "pending_consent"), "extension list includes the pending pack");
      const consented = await desktop.rpc("extensions.consent", { id: "theme-test", version: "1.0.0", treeSha256: installed.treeSha256, granted: true });
      assert(consented.status === "active" && consented.active === true && consented.needsConsent === false, "extension consent activates the pack");
      const installedCopy = join(profile, "workspace", "extensions", "theme-test", "1.0.0", "themes", "test.json");
      writeFileSync(installedCopy, JSON.stringify({ name: "Hot Reloaded", colors: { accent: "#123456" } }));
      const reloaded = await desktop.rpc("extensions.reload", { id: "theme-test", version: "1.0.0" });
      assert(reloaded.treeSha256 !== installed.treeSha256, "hot reload detects changed bytes");
      assert(reloaded.status === "pending_consent" && reloaded.needsConsent === true && reloaded.changes.includes("bytes"), "hot reload re-asks consent on changed bytes");
      const wrongReloadConsent = await desktop.rpc("extensions.consent", { id: "theme-test", version: "1.0.0", treeSha256: installed.treeSha256, granted: true }).then(() => null, (error) => error);
      assert(wrongReloadConsent && wrongReloadConsent.code === "consent_mismatch", "extension consent requires the new tree hash");
      const reloadConsent = await desktop.rpc("extensions.consent", { id: "theme-test", version: "1.0.0", treeSha256: reloaded.treeSha256, granted: true });
      assert(reloadConsent.status === "active" && reloadConsent.treeSha256 === reloaded.treeSha256, "reloaded extension becomes active after fresh consent");
      const listAfter = await desktop.rpc("extensions.list");
      assert(listAfter.some((item) => item.id === "theme-test" && item.status === "active" && item.treeSha256 === reloaded.treeSha256), "extension list reflects the reloaded active version");
    } finally {
      rmSync(extensionSource, { recursive: true, force: true });
    }

    const resetInstance = await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "reset-inst" });
    await desktop.rpc("instances.start", { instanceId: "reset-inst" });
    await desktop.rpc("instances.event", { instanceId: "reset-inst", event: { type: "chat", user: "alice", text: "!hype" } });
    const runningBeforeReset = await desktop.rpc("instances.state", { instanceId: "reset-inst" });
    assert(runningBeforeReset.status === "running" && runningBeforeReset.state.meter === 10, "the reset instance is running before reset");
    const pinned = await desktop.rpc("goofs.resetState", { instanceId: "reset-inst", confirm: false });
    assert(pinned.reset === false && pinned.compatibility.compatible === true, "a compatible contract pins the running instance without resetting");
    const pinnedState = await desktop.rpc("instances.state", { instanceId: "reset-inst" });
    assert(pinnedState.status === "running" && pinnedState.state.meter === 10, "a running instance restarts after a compatible pin");

    const goofDir = join(profile, "workspace", "goofs", "chat-chaos-meter");
    const statePath = join(goofDir, "state.ts");
    const logicPath = join(goofDir, "logic.ts");
    let stateSource = readFileSync(statePath, "utf8");
    stateSource = stateSource.replace("  last: string;\n};", "  last: string;\n  extra: number;\n};");
    stateSource = stateSource.replace('      "last",\n    ],', '      "last",\n      "extra",\n    ],');
    stateSource = stateSource.replace("      last: { type: \"string\", maxLength: 200 },\n    },", "      last: { type: \"string\", maxLength: 200 },\n      extra: { type: \"integer\", minimum: 0, maximum: 1000 },\n    },");
    stateSource = stateSource.replace('    last: raw.last ?? "",\n  };', '    last: raw.last ?? "",\n    extra: raw.extra ?? 0,\n  };');
    writeFileSync(statePath, stateSource);
    let logicSource = readFileSync(logicPath, "utf8");
    logicSource = logicSource.replace('    last: "",\n  },', '    last: "",\n    extra: 0,\n  },');
    writeFileSync(logicPath, logicSource);
    const changedValidation = await desktop.rpc("goofs.validate", { goofId: "chat-chaos-meter" });
    assert(changedValidation.ok === true && changedValidation.status === "ready", "the edited goof with a new required field validates");
    assert(changedValidation.report.stateContract.schema.required.includes("extra"), "the new state contract requires the new field");
    const secondInstance = await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "reset-inst-new" });
    assert(secondInstance.goofId === "chat-chaos-meter", "a new instance records the new accepted contract");
    const needsConfirm = await desktop.rpc("goofs.resetState", { instanceId: "reset-inst", confirm: false });
    assert(needsConfirm.reset === false && needsConfirm.requiresConfirmation === true && needsConfirm.backupId === null, "an incompatible contract asks for reset confirmation");
    assert(needsConfirm.state.meter === 10, "the state stays untouched before reset confirmation");
    const afterNeedsConfirm = await desktop.rpc("instances.state", { instanceId: "reset-inst" });
    assert(afterNeedsConfirm.status === "running" && afterNeedsConfirm.state.meter === 10, "a running instance stays running while reset waits for confirmation");
    const reset = await desktop.rpc("goofs.resetState", { instanceId: "reset-inst", confirm: true });
    assert(reset.reset === true && reset.backupId, "a confirmed incompatible reset resets state with a backup");
    assert(reset.state.meter === 0 && reset.state.extra === 0 && reset.compatibility.compatible === false, "the reset state matches the new contract initial state");
    const resetState = await desktop.rpc("instances.state", { instanceId: "reset-inst" });
    assert(resetState.status === "running" && resetState.state.meter === 0 && resetState.state.extra === 0, "the running instance restarts into the reset state");

    kept = true;
    await desktop.close({ keepProfile: true });
    const db = new DatabaseSync(join(profile, "goofs.db"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT path, content FROM workspace_snapshots WHERE path = ?").all("state-backup/reset-inst");
      assert(rows.length === 1, "the reset backup is stored outside the workspace");
      const backup = JSON.parse(Buffer.from(rows[0].content).toString("utf8"));
      assert(backup.meter === 10, "the reset backup keeps the previous durable state");
    } finally {
      db.close();
    }
  } finally {
    if (!kept) await desktop.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

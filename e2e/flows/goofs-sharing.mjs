import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

async function checkReviewedReset(desktop, stateSource, logicSource) {
  const { profile } = desktop;
  const { id: goofId, path } = await desktop.rpc("goofs.fork", { goofId: "chat-chaos-meter", newId: "reset-review" });
  const first = { instanceId: "review-a" }, second = { instanceId: "review-b" };
  const play = target => desktop.rpc("instances.event", { ...target, event: { type: "chat", user: "alice", text: "!hype" } });
  for (const target of [first, second]) {
    await desktop.rpc("instances.create", { goofId, id: target.instanceId });
    await desktop.rpc("instances.start", target);
    assert((await play(target)).state.meter === 10, "each copy has its own progress");
  }
  await desktop.rpc("instances.stop", first);

  const installed = () => desktop.rpc("goofs.edit", { goofId });
  const base = await installed();
  const candidateId = "review-reset";
  const root = join(profile, "candidates", goofId, candidateId);
  const source = join(root, "source");
  const scratch = join(root, "scratch"), artifacts = join(root, "artifacts");
  mkdirSync(scratch, { recursive: true });
  mkdirSync(artifacts, { recursive: true });
  const original = join(root, "original");
  cpSync(path, original, { recursive: true });
  writeFileSync(join(path, "state.ts"), stateSource);
  writeFileSync(join(path, "logic.ts"), logicSource);
  const checked = await desktop.rpc("goofs.validate", { goofId });
  assert(checked.ok && checked.report.requiresReset && checked.report.previewStatus === "captured",
    "the checked revision has a clean preview and requires a reset");
  cpSync(path, source, { recursive: true });
  cpSync(original, path, { recursive: true });
  const candidate = {
    id: candidateId, goofId, root, source, scratch, artifacts, kind: "regeneration", status: "ready",
    baseVersion: base.version, baseTreeSha256: base.treeSha256, createdAt: Date.now(), report: checked.report,
  };
  await desktop.rpc("settings.set", { key: "goof.candidate." + candidateId, value: JSON.stringify(candidate) });
  await desktop.rpc("settings.set", { key: "goof.candidates." + goofId, value: JSON.stringify([candidateId]) });
  const accept = () => desktop.rpc("goofs.accept", { candidateId, acceptTestChanges: true, acceptViewChange: true, resetState: true });
  const db = new DatabaseSync(join(profile, "goofs.db"));
  try {
    const saved = () => db.prepare(`SELECT i.id, i.status, i.state_json, d.revision, d.state_json AS durable, b.value AS boot,
      p.value AS pin, c.value AS contract FROM instances i JOIN durable_state d ON d.instance_id=i.id
      JOIN settings b ON b.key='instance.boot.' || i.id JOIN settings p ON p.key='goof.instance-contract.' || i.id
      JOIN settings c ON c.key='goof.contract.' || i.goof_id WHERE i.goof_id=? ORDER BY i.id`).all(goofId);
    const live = saved();
    assert(live.length === 2, "both saves exist");
    await expectRpcError(accept(), "instance_running");
    assertEqual(saved(), live, "a running sibling protects all progress, boot data and contract pins");
    assert((await installed()).treeSha256 === base.treeSha256, "a refused reset leaves the installed files alone");
    assert((await play(second)).state.meter === 20, "refusing a reset leaves Live delivery intact");
    db.exec(`CREATE TRIGGER reject_stop BEFORE UPDATE ON instances WHEN NEW.id='review-b' AND NEW.status='stopped'
      BEGIN SELECT RAISE(FAIL,'disk full'); END`);
    await expectRpcError(desktop.rpc("instances.stop", second), "storage_error");
    await expectRpcError(accept(), "instance_running");
    await expectRpcError(desktop.rpc("instances.start", second), "instance_changed");
    db.exec("DROP TRIGGER reject_stop");
    await desktop.rpc("instances.stop", second);
    const installation = () => sha256Hex(JSON.stringify({
      workspace: db.prepare("SELECT * FROM goof_workspace WHERE goof_id=?").get(goofId),
      settings: db.prepare("SELECT * FROM settings WHERE key IN (?, ?, ?, ?) ORDER BY key")
        .all("goof.install." + goofId, "goof.candidate." + candidateId, "goof.candidates." + goofId, "panel.active." + goofId),
      grants: db.prepare("SELECT * FROM consents WHERE subject_id=? ORDER BY id").all(goofId),
      cases: db.prepare("SELECT * FROM scenarios WHERE goof_id=? ORDER BY id").all(goofId),
    }));
    const stopped = saved(), originalInstall = installation();
    for (const key of ["goof.instance-contract.review-b", "goof.candidate.review-reset"]) {
      db.exec(`CREATE TRIGGER reject_write BEFORE UPDATE ON settings WHEN NEW.key='${key}'
        BEGIN SELECT RAISE(FAIL,'disk full'); END`);
      try {
        await expectRpcError(accept(), "storage_error");
      } finally {
        db.exec("DROP TRIGGER reject_write");
      }
      assertEqual(saved(), stopped, "a failure writing " + key + " rolls back both copies");
      assertEqual(installation(), originalInstall, "a failed reset keeps the recorded installation and permissions");
      assert((await installed()).treeSha256 === base.treeSha256, "a failed reset restores the original goof");
    }
    const result = await accept();
    assertEqual(result.resetInstances.sort(), [first.instanceId, second.instanceId], "the same revision can be retried");
    const updated = saved();
    assert(updated.length === 2 && updated.every(row => row.status === "stopped" &&
      [JSON.parse(row.state_json), JSON.parse(row.durable), JSON.parse(row.boot).initialState]
        .every(s => s.meter === 0 && s.extra === 0) && row.pin === row.contract),
      "confirmed reset updates both stopped copies together");
    const backups = db.prepare("SELECT content FROM workspace_snapshots WHERE path = ?").all("state-backup/review-b");
    assert(backups.some(row => JSON.parse(Buffer.from(row.content)).meter === 20), "the previous score is backed up");
    const resumed = await desktop.rpc("instances.start", second);
    assert(resumed.status === "running" && resumed.state.extra === 0, "the new contract starts after an explicit reset");
    await desktop.rpc("instances.stop", second);
  } finally {
    db.close();
  }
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

    assert(manifest.goofApi === 1 && JSON.parse(entries.get("goof.json")).goofApi === 1,
      "the archive and source declare the same Goof API");
    for (const target of ["manifest.json", "goof.json"]) {
      const future = mutatePackage(archive, (files, pkg) => {
        if (target === "manifest.json") pkg.goofApi = 999;
        else replaceFile(files, pkg, target, JSON.stringify({ ...JSON.parse(entries.get(target)), goofApi: 999 }));
      });
      await expectRpcError(desktop.rpc("goofs.import", { bytesBase64: future.toString("base64") }), "unsupported_goof_api");
    }
    const duplicate = await desktop.rpc("goofs.import", { bytesBase64: first.bytesBase64 });
    assert(duplicate.status === "staged" && duplicate.ok === true, "duplicate package stages cleanly");
    const previewKeys = duplicate.preview.requiredPermissions.map((permission) => permission.action + ":" + permission.resource).sort();
    assert(previewKeys.length === 3 && previewKeys.includes("twitch.chat.read:twitch/chat") && previewKeys.includes("state.read:state") && previewKeys.includes("controls.update:controls"), "import preview lists the goof and panel capabilities together");
    assert(duplicate.preview.tests.length >= 3 && duplicate.preview.tests.every((test) => test.status === "passed"), "import preview runs approved scenarios in the test host");
    assert(duplicate.preview.warnings.some((warning) => warning.includes("not a signed curated artifact")), "unsigned import warns about provenance");
    const declineImport = await desktop.rpc("goofs.import", { bytesBase64: first.bytesBase64 });
    const declined = await desktop.rpc("goofs.importDecide", { sessionId: declineImport.id, decision: "decline", consents: [] });
    assert(declined.status === "declined" && declined.enabled === false && !declined.goofId, "Decline adds nothing to the workspace");
    assert(!existsSync(join(profile, "imports", declineImport.id)), "Decline removes the staged import files");
    const declinedAgain = await desktop.rpc("goofs.importDecide", { sessionId: declineImport.id, decision: "install_disabled", consents: [], newId: "declined-goof" }).then(() => null, (error) => error);
    assert(declinedAgain && declinedAgain.code === "import_not_staged", "a declined package cannot be installed later");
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
    const disabledPanel = await desktop.rpc("panel.dispatch", { panelId: "consent-goof", actionId: "action.reset" }).then(() => null, (error) => error);
    assert(disabledPanel && disabledPanel.code === "panel_inactive", "a disabled import contributes no panel");
    const enabled = await desktop.rpc("goofs.consent", {
      goofId: "consent-goof", packageDigest: disabledImport.packageDigest,
      consents: consentAll(disabledImport.preview.requiredPermissions),
    });
    assert(enabled.enabled === true && enabled.packageDigest === disabledImport.packageDigest && enabled.capabilities.length === disabledImport.preview.requiredPermissions.length, "consent enables the install pinned to the digest");
    const enabledPanelAction = await desktop.rpc("panel.dispatch", { panelId: "consent-goof", actionId: "action.reset" });
    assert(enabledPanelAction.queued === true, "approving the package activates its panel with the same consent");
    await desktop.rpc("panel.drainActions", { panelId: "consent-goof" });
    const consentInstance = await desktop.rpc("instances.create", { goofId: "consent-goof", id: "consent-inst" });
    assert(consentInstance.goofId === "consent-goof", "a consented import can create an instance");
    const target = { instanceId: "consent-inst" };
    await desktop.rpc("instances.start", target);
    await desktop.rpc("instances.stop", target);
    const ledger = new DatabaseSync(join(profile, "goofs.db"));
    const key = "goof.install.consent-goof";
    const original = ledger.prepare("SELECT value FROM settings WHERE key=?").get(key).value;
    const change = ledger.prepare("UPDATE settings SET value=? WHERE key=?");
    try {
      const other = JSON.parse(original);
      other.treeSha256 = "0".repeat(64);
      other.capabilities.push({ action: "twitch.events.read", resource: "twitch/events", effect: "allow" });
      change.run(JSON.stringify(other), key);
      const blocked = await desktop.rpc("instances.start", target).then(() => null, error => error);
      assert(blocked?.message.includes("tree_changed"), "a cached build cannot borrow the next revision's consent");
    } finally {
      change.run(original, key);
      ledger.close();
    }
    await desktop.rpc("instances.start", target);
    await desktop.rpc("instances.stop", target);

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

    const panel = await desktop.rpc("panel.compile", { goofId: "chat-chaos-meter" });
    assert(panel.status === "active" && panel.needsConsent === false, "a compiled workspace panel activates with its goof");
    assert(panel.manifest.tree.nodes.length > 0 && panel.manifest.treeFingerprint, "panel compile returns a declarative tree and fingerprint");
    assert(panel.manifest.capabilities.some((capability) => capability.action === "state.read"), "panel declares state read capability");
    assert(panel.active && panel.active.treeFingerprint === panel.manifest.treeFingerprint, "the active panel matches the compiled tree");
    const recompiled = await desktop.rpc("panel.compile", { goofId: "chat-chaos-meter" });
    assert(recompiled.status === "active" && recompiled.needsConsent === false, "an unchanged compiled panel stays active");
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

    const importedId = "chat-chaos-meter";
    await desktop.rpc("goofs.rename", { goofId: importedId, name: "Replacement copy" });
    // Exercise local edits on the editable fork; an import's consent belongs to its exact tree.
    const imported = join(profile, "workspace", "goofs", "chat-chaos-meter", "logic.ts");
    writeFileSync(imported, readFileSync(imported, "utf8") + "\n");
    await expectRpcError(desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "changed-import" }), "tree_changed");
    const path = join(profile, "workspace", "goofs", importedId);
    const installKey = "goof.install." + importedId;
    const sqlite = new DatabaseSync(join(profile, "goofs.db"));
    const setting = sqlite.prepare("SELECT value FROM settings WHERE key=?");
    try {
      const replacement = setting.get(installKey).value;
      await desktop.rpc("ui.start");
      await desktop.rpc("ui.resize", { width: 1280, height: 800 });
      const click = async name => {
        const button = await waitFor(async () => {
          const s = await desktop.rpc("ui.snapshot", { waitMs: 120 });
          return s.elements.find(e => e.role === "button" && e.name === name && !e.disabled);
        }, { label: name, timeout: 10000 });
        return desktop.rpc("ui.click", { target: "path:" + button.path });
      };
      await click("Library");
      await desktop.rpc("ui.setInput", { key: "library.search", value: "Replacement copy" });
      const menu = await click("Manage Replacement copy");
      assert(menu.elements.some(e => e.key === "library-actions" && e.name === "Manage Replacement copy") &&
        !menu.texts.includes("Tomato Throw"), "search isolates the workspace replacement and opens its menu");
      const details = await click("Details");
      assert(details.elements.some(e => e.key === "modal-dialog" && e.name === "Replacement copy") &&
        details.texts.includes(importedId), "the menu shows details for the selected replacement");
      const closed = await desktop.rpc("ui.key", { key: "Escape" });
      assert(closed.screen === "Library" && !closed.elements.some(e => e.key === "modal-dialog"), "Escape returns to the filtered Library");
      await click("Manage Replacement copy");
      const confirm = await click("Delete");
      assert(confirm.confirm?.title === "Delete Replacement copy?" && existsSync(path),
        "deletion waits for confirmation and names the selected replacement");
      await click("Confirm delete");
      await waitFor(() => !existsSync(path), { label: "removed replacement" });
      const check = () => desktop.rpc("goofs.validate", { goofId: importedId });
      assert((await check()).ok, "deleting a replacement restores the bundled goof");
      assert(!setting.get(installKey), "deletion retires only the replacement consent");
      const restored = await waitFor(async () => {
        const s = await desktop.rpc("ui.snapshot", { waitMs: 120 });
        return s.goofs.find(g => g.id === importedId && g.origin === "curated" && g.readOnly);
      }, { label: "restored bundled goof in Library" });
      const cleared = await click("Clear search");
      assert(cleared.texts.includes("Tomato Throw"), "clearing an empty search restores other examples");
      await desktop.rpc("ui.setInput", { key: "library.search", value: importedId });
      const bundled = await desktop.rpc("ui.click", { target: "key:library-manage-" + importedId });
      assert(bundled.elements.some(e => e.key === "library-actions" && e.name === "Manage " + restored.name) &&
        bundled.texts.includes("Make a copy") && !bundled.elements.some(e => e.role === "button" && ["Rename", "Delete"].includes(e.name)),
        "the restored example allows a copy and protects the bundled files");
      await click("Export…");
      const exported = join(profile, "workspace", "exports", `${importedId}-${restored.version}.goof`);
      await waitFor(async () => {
        const s = await desktop.rpc("ui.snapshot", { waitMs: 120 });
        return s.toasts.some(t => t.title === "Goof exported") && existsSync(exported);
      }, { timeout: 20000, label: "Library export of the restored example" });
      assert(readFileSync(exported).equals(archive), "Library exports the original bundled package after a replacement is removed");

      // Creating a saved run pins a workspace copy and changes the export's provenance.
      sqlite.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 1)").run(installKey, replacement);
      assert((await check()).ok, "old orphaned consent does not block the bundled goof");
      await desktop.rpc("instances.create", { goofId: importedId, id: "original" });
      await desktop.rpc("instances.start", { instanceId: "original" });
      await desktop.rpc("instances.stop", { instanceId: "original" });
      assert(!setting.get(installKey), "the new curated copy does not inherit the deleted package's grants");
    } finally {
      sqlite.close();
    }

    const resetInstance = await desktop.rpc("instances.create", { goofId: explicitFork.id, id: "reset-inst" });
    await desktop.rpc("instances.start", { instanceId: "reset-inst" });
    await desktop.rpc("instances.event", { instanceId: "reset-inst", event: { type: "chat", user: "alice", text: "!hype" } });
    const runningBeforeReset = await desktop.rpc("instances.state", { instanceId: "reset-inst" });
    assert(runningBeforeReset.status === "running" && runningBeforeReset.state.meter === 10, "the reset instance is running before reset");
    const pinned = await desktop.rpc("goofs.resetState", { instanceId: "reset-inst", confirm: false });
    assert(pinned.reset === false && pinned.compatibility.compatible === true, "a compatible contract pins the running instance without resetting");
    const pinnedState = await desktop.rpc("instances.state", { instanceId: "reset-inst" });
    assert(pinnedState.status === "running" && pinnedState.state.meter === 10, "a running instance restarts after a compatible pin");

    const goofDir = join(profile, "workspace", "goofs", explicitFork.id);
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
    const changedValidation = await desktop.rpc("goofs.validate", { goofId: explicitFork.id });
    assert(changedValidation.ok === true && changedValidation.status === "ready", "the edited goof with a new required field validates");
    assert(changedValidation.report.stateContract.schema.required.includes("extra"), "the new state contract requires the new field");
    const secondInstance = await desktop.rpc("instances.create", { goofId: explicitFork.id, id: "reset-inst-new" });
    assert(secondInstance.goofId === explicitFork.id, "a new instance records the new accepted contract");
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

    await checkReviewedReset(desktop, stateSource, logicSource);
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

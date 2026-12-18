import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, waitFor } from "../lib/util.mjs";

export default async function run() {
  const desktop = await startDesktop();
  try {
    await desktop.rpc("settings.set", { key: "ui.shortcut.palette", value: "mod+p" });
    await desktop.rpc("settings.set", { key: "ui.shortcut.quit", value: "mod+x" });
    const initial = await desktop.rpc("ui.start");
    assert(initial.screen === "Dashboard" && initial.palette === false, "the headless Rune UI starts on the dashboard");

    const snapshot = async (waitMs = 150) => desktop.rpc("ui.snapshot", { waitMs });
    const waitSnapshot = (predicate, label, timeout = 8000) =>
      waitFor(async () => {
        const current = await snapshot();
        return predicate(current) ? current : null;
      }, { timeout, interval: 120, label });
    const clickWait = async (target, predicate, label, timeout = 8000) => {
      await desktop.rpc("ui.click", { target });
      return waitSnapshot(predicate, label, timeout);
    };
    const assertA11y = (snap, label) => {
      assert(snap.a11y && Array.isArray(snap.a11y.issues), label + " exposes the Rune a11y audit");
      assert(snap.a11y.unnamedInteractive.length === 0, label + " names every interactive control: " + JSON.stringify(snap.a11y.unnamedInteractive.slice(0, 5)));
      const unnamed = snap.a11y.issues.filter((issue) => issue.rule === "unnamed-control");
      assert(unnamed.length === 0, label + " has no unnamed-control audit issues: " + JSON.stringify(unnamed.slice(0, 5)));
    };
    const waitGoofJob = (jobId) =>
      waitFor(async () => {
        const job = await desktop.rpc("goofs.job", { jobId });
        return job.status === "succeeded" || job.status === "failed" || job.status === "cancelled" ? job : null;
      }, { timeout: 40_000, interval: 100, label: "goof job " + jobId });

    const loaded = await waitSnapshot((snap) => snap.goofs.length >= 3, "Rune UI bridge initial snapshot");
    assert(loaded.goofs.some((goof) => goof.id === "chat-chaos-meter" && goof.origin === "curated" && goof.readOnly), "the Rune UI lists curated goofs as read-only");
    assert(loaded.texts.join("\n").includes("Goofs Factory") && loaded.texts.join("\n").includes("Library"), "the Rune runtime renders the window chrome and sidebar");
    assert(loaded.attention.length === 0, "curated goofs without a local generated manifest do not flood attention");
    assertA11y(loaded, "Dashboard");

    const created = await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "ui-ccm", name: "Live Meter" });
    await desktop.rpc("instances.start", { instanceId: created.id });
    await desktop.rpc("instances.event", { instanceId: created.id, event: { type: "chat", user: "alice", text: "!chaos 50" } });
    const live = await waitSnapshot((snap) => {
      const instance = snap.instances.find((row) => row.id === "ui-ccm");
      return instance && instance.status === "running" && instance.state?.meter === 50 ? snap : null;
    }, "Rune UI realtime instance state");
    assert(live.instances.find((row) => row.id === "ui-ccm").state.commands === 1, "the Rune UI reflects runtime events through the bridge");
    assert(live.texts.includes("LIVE") && live.texts.includes("Live Meter"), "the sidebar lists the live instance in a LIVE section");

    const studio = await clickWait("Live Meter", (snap) => snap.screen === "Goof Studio" && snap.focus.instanceId === "ui-ccm" && snap.focus.goofId === "chat-chaos-meter", "clicking a live instance opens its control surface");
    assert(studio.texts.indexOf("Control panel") < studio.texts.indexOf("Details"), "the Studio shows the control panel before the diagnostics");
    assertA11y(studio, "Studio");
    await desktop.rpc("ui.click", { target: "Open overlay" });
    const overlay = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Overlay ready" ? snap : null, "Studio open overlay notice");
    assert(overlay.toast.detail.includes("/obs/ui-ccm"), "opening the overlay in test mode reports its URL without spawning a browser");
    await desktop.rpc("ui.click", { target: "Dismiss" });
    await desktop.rpc("ui.click", { target: "Validate" });
    const validated = await waitSnapshot((snap) => snap.toast && snap.toast.title === "The goof is valid" ? snap : null, "curated goof validation", 30000);
    assert(validated.toast.detail.includes("chat-chaos-meter"), "validating a curated goof resolves its built-in source");

    const oldPalette = await desktop.rpc("ui.key", { key: "cmd+k" });
    assert(oldPalette.palette === false, "the replaced shortcut no longer opens the command palette");
    const palette = await desktop.rpc("ui.key", { key: "cmd+p" });
    assert(palette.palette === true && palette.texts.join("\n").includes("Go to Settings"), "the configured Rune keyboard shortcut opens the command palette");
    assert(palette.paletteQuery === "" && palette.paletteSelected === 0 && palette.paletteResults > 1, "the palette opens with a clean query and the first row selected");
    assert(palette.focusedKey === "palette.input", "the palette autofocuses its search field");
    for (const group of ["Commands", "Goofs", "Instances", "Settings", "Integrations"]) {
      assert(palette.texts.includes(group), "the palette groups results including " + group);
    }
    assert(!palette.texts.includes("New session"), "the command palette has no duplicate New session command");
    assert(palette.texts.includes("New goof"), "the command palette labels the create action New goof");
    assert(palette.paletteLabel === "Go to Dashboard", "the palette starts on its first command");
    const down = await desktop.rpc("ui.key", { key: "ArrowDown" });
    assert(down.paletteSelected === 1 && down.paletteLabel === "Go to Library", "ArrowDown moves the palette selection");
    const up = await desktop.rpc("ui.key", { key: "ArrowUp" });
    assert(up.paletteSelected === 0 && up.paletteLabel === "Go to Dashboard", "ArrowUp moves the palette selection back");
    const end = await desktop.rpc("ui.key", { key: "End" });
    assert(end.paletteSelected === end.paletteResults - 1 && end.paletteLabel !== "Go to Dashboard", "End selects the last palette result");
    const home = await desktop.rpc("ui.key", { key: "Home" });
    assert(home.paletteSelected === 0 && home.paletteLabel === "Go to Dashboard", "Home selects the first palette result");
    const filtered = await desktop.rpc("ui.setInput", { key: "palette", value: "new goof" });
    assert(filtered.paletteQuery === "new goof" && filtered.paletteResults < palette.paletteResults && filtered.paletteResults >= 1, "typing filters the palette results");
    assert(filtered.paletteLabel === "New goof" && filtered.paletteSelected === 0, "the filtered palette selects the matching command");
    await desktop.rpc("ui.key", { key: "Enter" });
    const entered = await waitSnapshot((snap) => snap.palette === false && snap.screen === "Customize AI" && snap.sessions.some((session) => session.title === "New goof") ? snap : null, "Enter activates the selected palette result");
    assert(entered.paletteQuery === "", "the palette clears its query when it closes");
    const reopened = await desktop.rpc("ui.key", { key: "cmd+p" });
    assert(reopened.palette === true && reopened.paletteQuery === "" && reopened.paletteSelected === 0, "reopening the palette clears the old query and selection");
    assert(reopened.texts.includes("Sessions"), "the palette includes sessions after one exists");
    const escaped = await desktop.rpc("ui.key", { key: "Escape" });
    assert(escaped.palette === false && escaped.screen === "Customize AI" && escaped.paletteQuery === "", "Escape closes the palette without navigating");
    assert(escaped.focusedKey !== "palette.input", "closing the palette releases its input focus");
    const reopenedForNav = await desktop.rpc("ui.key", { key: "cmd+p" });
    assert(reopenedForNav.palette === true && reopenedForNav.texts.join("\n").includes("Go to Settings"), "the palette opens again after closing");
    const settings = await clickWait("Go to Settings", (snap) => snap.screen === "Settings" && snap.palette === false, "clicking a palette entry navigates the Rune UI");
    assert(settings.settingsPage === "General" && settings.texts.includes("General"), "Settings opens on real General page");

    const settingsPages = [
      ["General", "Version"],
      ["Appearance", "Theme"],
      ["Shortcuts", "Command palette"],
      ["Twitch", "Channel"],
      ["OBS", "Manual connection"],
      ["Models & Voice", "Language model"],
      ["Server & Updates", "Library sync"],
      ["Extensions", "Install pack"],
      ["Local service", "Issue pairing code"],
      ["Workspace", "Profile"],
    ];
    for (const [page, snippet] of settingsPages) {
      const view = await clickWait(page, (snap) => snap.screen === "Settings" && snap.settingsPage === page, "Settings page " + page);
      assert(view.texts.join("\n").includes(snippet), "Settings renders the " + page + " page");
      assertA11y(view, "Settings " + page);
    }
    const updatesPage = await clickWait("Server & Updates", (snap) => snap.settingsPage === "Server & Updates", "Settings Server & Updates");
    assert(updatesPage.texts.includes("Server account") && updatesPage.texts.includes("Check updates"), "Server & Updates keeps sync and update actions on its own page");
    assert(!updatesPage.texts.includes("Language model"), "Settings renders only one page at a time");
    const signedOutBefore = updatesPage.toasts.filter((toast) => toast.title === "Signed out").length;
    await desktop.rpc("ui.click", { target: "Sign out" });
    const signOutConfirm = await waitSnapshot((snap) => snap.confirm && snap.confirm.title.includes("Sign out") ? snap : null, "Sign out confirmation");
    assert(signOutConfirm.toasts.filter((toast) => toast.title === "Signed out").length === signedOutBefore, "Sign out waits for confirmation before sending the command");
    await desktop.rpc("ui.click", { target: "Cancel" });
    const signOutCancelled = await waitSnapshot((snap) => snap.confirm === null ? snap : null, "Sign out confirmation cancelled");
    assert(signOutCancelled.toasts.filter((toast) => toast.title === "Signed out").length === signedOutBefore, "cancelling Sign out sends nothing");
    await desktop.rpc("ui.click", { target: "Sign out" });
    await waitSnapshot((snap) => snap.confirm && snap.confirm.label === "Confirm sign out" ? snap : null, "Sign out confirmation reopened");
    await desktop.rpc("ui.click", { target: "Confirm sign out" });
    const signedOut = await waitSnapshot((snap) => snap.confirm === null && snap.toast && snap.toast.title === "Signed out" ? snap : null, "Sign out confirmed");
    assert(signedOut.screen === "Settings" && signedOut.toast.title === "Signed out", "confirming Sign out sends the command once");

    const servicePage = await clickWait("Local service", (snap) => snap.settingsPage === "Local service", "Settings Local service");
    assert(servicePage.texts.includes("Rotate install key"), "Local service exposes key rotation");
    await desktop.rpc("ui.click", { target: "Rotate install key" });
    const rotateConfirm = await waitSnapshot((snap) => snap.confirm && snap.confirm.title.includes("Rotate the install key") ? snap : null, "rotate install key confirmation");
    assert(!rotateConfirm.toasts.some((toast) => toast.title === "Capability rotated"), "rotating a key waits for confirmation before sending the command");
    await desktop.rpc("ui.click", { target: "Confirm rotate key" });
    const rotated = await waitSnapshot((snap) => snap.confirm === null && snap.toast && snap.toast.title === "Capability rotated" ? snap : null, "rotate install key confirmed");
    assert(rotated.toast.detail.includes("install"), "confirming rotation sends the install key command");

    const dashboard = await clickWait("Dashboard", (snap) => snap.screen === "Dashboard", "sidebar Dashboard");
    assert(dashboard.texts.includes("Manage OBS") && dashboard.texts.includes("Manage Twitch"), "Dashboard shows compact integration jumps");
    assertA11y(dashboard, "Dashboard");
    await desktop.rpc("ui.click", { target: "Stop" });
    const stopped = await waitSnapshot((snap) => snap.instances.every((instance) => instance.id !== "ui-ccm" || instance.status === "stopped"), "Dashboard stop action");
    assert(stopped.screen === "Dashboard", "stopping an instance keeps the Dashboard open");
    await desktop.rpc("ui.click", { target: "Start" });
    await waitSnapshot((snap) => snap.instances.some((instance) => instance.id === "ui-ccm" && instance.status === "running"), "Dashboard start action", 30000);
    await desktop.rpc("ui.click", { target: "Open overlay" });
    await waitSnapshot((snap) => snap.toast && snap.toast.title === "Overlay ready", "Dashboard open overlay notice");
    await desktop.rpc("ui.click", { target: "Dismiss" });

    const library = await clickWait("Library", (snap) => snap.screen === "Library", "sidebar Library");
    assert(library.texts.includes("Open overlay") && library.texts.includes("Stop"), "Library cards expose live actions and a running state");
    assertA11y(library, "Library");
    const clearedBeforeStop = await desktop.rpc("ui.key", { key: "Escape" });
    assert(clearedBeforeStop.toasts.length === 0, "Escape clears stale notices before the action tests");
    await desktop.rpc("ui.click", { target: "Stop" });
    const stoppedOnce = await waitSnapshot((snap) => snap.instances.every((instance) => instance.id !== "ui-ccm" || instance.status === "stopped") && snap.toasts.some((toast) => toast.title === "Goof stopped") ? snap : null, "Library stop action");
    assert(stoppedOnce.toasts.filter((toast) => toast.title === "Goof stopped").length === 1, "stopping an instance sends one command");
    await desktop.rpc("ui.click", { target: "Open overlay" });
    await desktop.rpc("ui.click", { target: "Open overlay" });
    const stacked = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Overlay ready" && snap.toasts.some((toast) => toast.title === "Goof stopped") && snap.toasts.some((toast) => toast.title === "Overlay ready") ? snap : null, "notices stack");
    assert(stacked.toasts.filter((toast) => toast.title === "Overlay ready").length === 1, "double-clicking a pending Open overlay sends only one command");
    assert(stacked.toasts.length >= 2, "notices stack instead of replacing one toast");
    const stackBefore = stacked.toasts.length;
    const afterDismiss = await desktop.rpc("ui.click", { target: "Dismiss" });
    const dismissed = await waitFor(async () => {
      const current = await snapshot();
      return current.toasts.length === stackBefore - 1 && !current.toasts.some((toast) => toast.title === "Overlay ready") ? current : null;
    }, { timeout: 5000, interval: 100, label: "Dismiss removes the newest notice" });
    assert(dismissed.toasts.length === stackBefore - 1 && afterDismiss.palette === false, "Dismiss removes one notice from the stack");
    const clearedToasts = await desktop.rpc("ui.key", { key: "Escape" });
    assert(clearedToasts.toasts.length === 0, "Escape clears notices when no modal is open");
    await desktop.rpc("ui.click", { target: "Run" });
    await waitSnapshot((snap) => snap.instances.some((instance) => instance.id === "ui-ccm" && instance.status === "running"), "Library Run action", 30000);

    const beforeFork = await snapshot();
    await desktop.rpc("ui.click", { target: "Fork" });
    const forked = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Goof forked" && snap.goofs.length === beforeFork.goofs.length + 1 ? snap : null, "Library fork creates a workspace goof");
    const beforeForkIds = new Set(beforeFork.goofs.map((goof) => goof.id));
    const forkedGoof = forked.goofs.find((goof) => !beforeForkIds.has(goof.id));
    assert(forkedGoof && forkedGoof.origin === "workspace", "the forked goof appears as a workspace goof");
    assert(forked.texts.includes("Delete"), "workspace goof cards expose Delete");
    await desktop.rpc("ui.click", { target: "Delete" });
    const deleteConfirm = await waitSnapshot((snap) => snap.confirm && snap.confirm.title.includes("Delete") ? snap : null, "Delete goof confirmation");
    assert(deleteConfirm.goofs.some((goof) => goof.id === forkedGoof.id), "Delete waits for confirmation before removing the goof");
    await desktop.rpc("ui.click", { target: "Cancel" });
    const deleteCancelled = await waitSnapshot((snap) => snap.confirm === null ? snap : null, "Delete goof cancelled");
    assert(deleteCancelled.goofs.some((goof) => goof.id === forkedGoof.id), "cancelling Delete keeps the workspace goof");
    await desktop.rpc("ui.click", { target: "Delete" });
    await waitSnapshot((snap) => snap.confirm && snap.confirm.label === "Confirm delete" ? snap : null, "Delete goof confirmation reopened");
    await desktop.rpc("ui.click", { target: "Confirm delete" });
    const deletedGoof = await waitSnapshot((snap) => snap.confirm === null && snap.toast && snap.toast.title === "Goof deleted" ? snap : null, "Delete goof confirmed");
    assert(!deletedGoof.goofs.some((goof) => goof.id === forkedGoof.id), "confirming Delete removes the workspace goof from the library");

    await desktop.rpc("ui.setInput", { key: "library.importPath", value: "" });
    await desktop.rpc("ui.click", { target: "Import goof" });
    const invalidImport = await waitSnapshot((snap) => snap.importError ? snap : null, "Library import path validation");
    assert(invalidImport.importError.includes("Enter"), "an empty import path shows a validation error");
    const exported = await desktop.rpc("goofs.export", { goofId: "chat-chaos-meter" });
    const packagePath = join(desktop.profile, "ui-import.goof");
    writeFileSync(packagePath, Buffer.from(exported.bytesBase64, "base64"));
    await desktop.rpc("ui.setInput", { key: "library.importPath", value: packagePath });
    await desktop.rpc("ui.click", { target: "Import goof" });
    const staged = await waitSnapshot((snap) => snap.pendingImport && snap.pendingImport.sessionId ? snap : null, "Library package staged for review", 30000);
    assert(staged.texts.includes("Staged import") && staged.texts.includes("Replace") && staged.texts.includes("Fork"), "Library surfaces imported package decisions");
    await desktop.rpc("ui.click", { target: "Replace" });
    const replaceConfirm = await waitSnapshot((snap) => snap.confirm && snap.confirm.title.includes("Replace") ? snap : null, "Replace import confirmation");
    assert(replaceConfirm.pendingImport && replaceConfirm.pendingImport.sessionId === staged.pendingImport.sessionId, "Replace waits for confirmation before sending the decision");
    await desktop.rpc("ui.click", { target: "Cancel" });
    const replaceCancelled = await waitSnapshot((snap) => snap.confirm === null ? snap : null, "Replace import cancelled");
    assert(replaceCancelled.pendingImport && replaceCancelled.pendingImport.sessionId === staged.pendingImport.sessionId, "cancelling Replace keeps the staged import");
    await desktop.rpc("ui.click", { target: "Replace" });
    await waitSnapshot((snap) => snap.confirm && snap.confirm.label === "Confirm replace" ? snap : null, "Replace import confirmation reopened");
    await desktop.rpc("ui.click", { target: "Confirm replace" });
    const replaced = await waitSnapshot((snap) => snap.confirm === null && snap.toast && (snap.toast.title === "Import installed" || snap.toast.title === "The import was not installed") ? snap : null, "Replace import confirmed", 15000);
    assert(/import/i.test(replaced.toast.title), "confirming Replace sends the import decision once");

    await desktop.rpc("ui.click", { target: "Dashboard" });
    const newGoof = await clickWait("New goof", (snap) => snap.screen === "Customize AI" && snap.sessions.some((session) => session.title === "New goof"), "Dashboard New goof");
    assert(newGoof.texts.includes("Start a new goof"), "a new goof opens Customize with a quick-start goal surface");
    await desktop.rpc("ui.setInput", { key: "customize.rename", value: "Overlay Launch" });
    await desktop.rpc("ui.click", { target: "Rename" });
    await waitSnapshot((snap) => snap.sessions.some((session) => session.title === "Overlay Launch"), "Customize session rename");
    await desktop.rpc("agent.session.create", { kind: "app", title: "Other Session" });
    await waitSnapshot((snap) => snap.sessions.some((session) => session.title === "Other Session"), "second session appears");
    await desktop.rpc("ui.setInput", { key: "customize.sessionSearch", value: "Overlay" });
    const searched = await waitSnapshot((snap) => snap.sessionSearch === "Overlay" && snap.texts.includes("Overlay Launch") && !snap.texts.includes("Other Session"), "Customize session search");
    assert(searched.texts.includes("Overlay Launch"), "session search keeps matching sessions");
    await desktop.rpc("ui.setInput", { key: "customize.sessionSearch", value: "" });
    await waitSnapshot((snap) => snap.texts.includes("Other Session"), "session search clears");
    await desktop.rpc("ui.click", { target: "Hide side pane" });
    const hidden = await waitSnapshot((snap) => snap.sidePane === false && !snap.texts.includes("Approvals"), "collapsed Customize side pane");
    assert(hidden.sidePane === false, "the Customize side pane collapses");
    await desktop.rpc("ui.click", { target: "Show side pane" });
    await waitSnapshot((snap) => snap.sidePane === true && snap.texts.includes("Approvals"), "expanded Customize side pane");

    await desktop.rpc("obs.connect", {});
    await desktop.rpc("obs.write", { operation: "scene.switch", target: "Break" });
    await waitSnapshot((snap) => snap.attention.some((row) => row.kind === "obs"), "OBS confirmation enters global attention");
    const attention = await clickWait("Needs attention", (snap) => snap.screen === "Needs attention", "sidebar Needs attention");
    assert(attention.texts.join("\n").includes("OBS scene.switch Break"), "Needs attention lists the OBS confirmation");
    await desktop.rpc("ui.click", { target: "Allow" });
    await waitSnapshot((snap) => snap.attention.every((row) => row.kind !== "obs"), "OBS decision clears attention");

    const owner = await desktop.rpc("agent.session.create", { kind: "app", title: "Approval owner" });
    await desktop.rpc("agent.session.message", { sessionId: owner.id, content: 'tool {"tool":"write_file","path":"note.txt","content":"hello"}' });
    const approval = await waitSnapshot((snap) => snap.attention.some((row) => row.kind === "approval"), "non-focused approval enters global attention");
    assert(approval.attention.some((row) => row.title.includes("workspace.write note.txt")), "Needs attention names a pending approval from another session");
    assert(approval.texts.includes("Allow") && approval.texts.includes("Deny"), "Needs attention offers Allow and Deny in place");
    await desktop.rpc("ui.click", { target: "Allow" });
    await waitSnapshot((snap) => snap.attention.every((row) => row.kind !== "approval"), "approval decision clears attention");

    for (let index = 1; index <= 6; index += 1) {
      const id = "ui-fork-" + index;
      await desktop.rpc("goofs.fork", { goofId: "chat-chaos-meter", newId: id });
      const manifestPath = join(desktop.profile, "workspace", "goofs", id, "goof.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.name = "Ui Fork " + index;
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    }
    await desktop.rpc("ui.click", { target: "Refresh" });
    const manyGoofs = await waitSnapshot((snap) => snap.goofs.length >= 9 && snap.texts.includes("Ui Fork 6"), "sidebar lists more than eight goofs");
    assert(manyGoofs.texts.includes("Ui Fork 1") && manyGoofs.texts.includes("Ui Fork 6"), "every goof is reachable from the scrollable sidebar list");

    const draftQueued = await desktop.rpc("goofs.generate", {
      goal: "a preview review candidate", id: "ui-preview-goof", name: "Preview Candidate",
      hints: [], permissions: [], integrations: [],
    });
    const draftJob = await waitGoofJob(draftQueued.id);
    assert(draftJob.status === "succeeded" && draftJob.candidateId, "preview draft job stages a captured candidate");
    await desktop.rpc("goofs.accept", {
      candidateId: draftJob.candidateId, acceptTestChanges: false, acceptViewChange: false, skipPreview: false, resetState: false,
    });
    const regenQueued = await desktop.rpc("goofs.regenerate", { goofId: "ui-preview-goof", redesignView: false });
    const regenJob = await waitGoofJob(regenQueued.id);
    assert(regenJob.status === "succeeded" && regenJob.candidateId, "preview regeneration stages a review candidate");
    const reviewCandidateId = regenJob.candidateId;
    await desktop.rpc("ui.click", { target: "Refresh" });
    await waitSnapshot((snap) => snap.goofs.some((goof) => goof.id === "ui-preview-goof"), "preview goof appears in the sidebar");
    const previewStudio = await clickWait("Preview Candidate", (snap) => snap.screen === "Goof Studio" && snap.focus.goofId === "ui-preview-goof" && snap.candidateRows.some((candidate) => candidate.id === reviewCandidateId && candidate.previewStatus === "captured"), "Studio shows the captured candidate preview", 12000);
    const reviewRow = previewStudio.candidateRows.find((candidate) => candidate.id === reviewCandidateId);
    assert(reviewRow.previewOk === true && reviewRow.previewStates.length >= 1, "candidate preview carries its capture states");
    assert(reviewRow.previewStates.every((state) => state.hasScreenshot && state.screenshotPath && existsSync(state.screenshotPath)), "every preview state exposes a screenshot file");
    assert(reviewRow.previewStates.every((state) => state.errors.length === 0 && state.console.length === 0), "the captured preview has no console or error lines");
    const previewTexts = previewStudio.texts.join("\n");
    assert(previewTexts.includes("captured") && previewTexts.includes("No preview errors") && previewTexts.includes("No console output"), "Studio shows preview status, console and errors");
    await desktop.rpc("ui.click", { target: "Open preview" });
    const previewOpen = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Preview ready" ? snap : null, "Studio Open preview notice");
    assert(previewOpen.toast.detail.endsWith(".png") && existsSync(previewOpen.toast.detail), "Open preview reports the captured screenshot path in test mode");
    await desktop.rpc("ui.click", { target: "Dismiss" });

    const previewCustomize = await clickWait("Customize AI", (snap) => snap.screen === "Customize AI" && snap.texts.includes("No preview errors"), "Customize shows the candidate preview");
    assert(previewCustomize.texts.includes("Open preview") && previewCustomize.texts.includes("No console output"), "Customize renders the same preview status and capture");
    await desktop.rpc("ui.click", { target: "Open preview" });
    await waitSnapshot((snap) => snap.toast && snap.toast.title === "Preview ready", "Customize Open preview notice");
    await desktop.rpc("ui.click", { target: "Dismiss" });

    await clickWait("Preview Candidate", (snap) => snap.screen === "Goof Studio" && snap.focus.goofId === "ui-preview-goof", "sidebar opens the preview goof studio");
    await desktop.rpc("ui.click", { target: "Reject" });
    const rejected = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Candidate rejected" && snap.candidateRows.some((candidate) => candidate.id === reviewCandidateId && candidate.status === "rejected"), "UI rejects the candidate");
    assertA11y(rejected, "Studio after rejection");
    await desktop.rpc("ui.click", { target: "Dismiss" });
    await waitSnapshot((snap) => snap.texts.includes("Retry"), "Retry action appears for the rejected candidate");
    await desktop.rpc("ui.click", { target: "Retry" });
    const retryQueued = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Retry queued" ? snap : null, "Retry queues a regeneration");
    const retryJobId = retryQueued.toast.detail.split(" · ")[1];
    assert(retryJobId, "Retry notice names the queued job");
    await desktop.rpc("ui.click", { target: "Dismiss" });
    const retryJob = await waitGoofJob(retryJobId);
    assert(retryJob.status === "succeeded" && retryJob.candidateId && retryJob.candidateId !== reviewCandidateId, "Retry stages a new candidate");
    const retryCandidateId = retryJob.candidateId;
    await waitSnapshot((snap) => snap.candidateRows.some((candidate) => candidate.id === retryCandidateId && candidate.previewStatus === "captured"), "retried candidate reaches the UI", 15000);
    await desktop.rpc("ui.click", { target: "Accept candidate" });
    const accepted = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Candidate accepted" && snap.candidateRows.some((candidate) => candidate.id === retryCandidateId && candidate.status === "accepted") ? snap : null, "UI accepts the retried candidate", 30000);
    assert(accepted.toast.detail.length > 0, "accepting the candidate reports the installed version and tree");
    await desktop.rpc("ui.click", { target: "Dismiss" });

    await clickWait("Dashboard", (snap) => snap.screen === "Dashboard", "sidebar Dashboard before keyboard traversal");
    const tabFocus = [];
    for (let step = 0; step < 5; step += 1) {
      const focused = await desktop.rpc("ui.key", { key: "tab" });
      const current = focused.focused;
      assert(current && current.focusVisible === true, "Tab shows a visible focus ring on step " + step);
      const name = current.name || current.accessibleName || current.label || current.text;
      assert(current.role && name && name.trim().length > 0, "Tab focuses a named control on step " + step + ": " + JSON.stringify(current));
      tabFocus.push(name);
    }
    assert(new Set(tabFocus).size >= 4, "Tab traversal reaches distinct controls: " + JSON.stringify(tabFocus));
    const back = await desktop.rpc("ui.key", { key: "shift+tab" });
    assert(back.focused && back.focused.focusVisible === true, "Shift+Tab moves focus back with a visible ring");
    assertA11y(back, "Dashboard after keyboard traversal");

    const beforeShortcut = await snapshot();
    const beforeCount = beforeShortcut.sessions.filter((session) => session.title === "New goof").length;
    await desktop.rpc("ui.key", { key: "cmd+n" });
    const shortcutNew = await waitSnapshot((snap) => snap.sessions.filter((session) => session.title === "New goof").length === beforeCount + 1, "mod+n creates a New goof session");
    assert(shortcutNew.screen === "Customize AI", "mod+n opens Customize AI");

    await desktop.rpc("agent.session.create", { kind: "app", title: "narrow layout session" });

    const settledViewport = async (label) => waitFor(async () => {
      const current = await snapshot(120);
      return current.viewport && current.viewport.right <= current.viewport.width + 0.5 ? current : null;
    }, { timeout: 5000, interval: 100, label });

    const showAtWidth = async (label, expected) => {
      await desktop.rpc("ui.key", { key: "cmd+p" });
      await desktop.rpc("ui.click", { target: label });
      return waitFor(async () => {
        const current = await snapshot(120);
        return current.screen === expected && current.palette === false && current.viewport.right <= current.viewport.width + 0.5 ? current : null;
      }, { timeout: 5000, interval: 100, label: label + " at narrow width" });
    };

    const screens = [
      ["Go to Dashboard", "Dashboard"],
      ["Go to Library", "Library"],
      ["Go to Goof Studio", "Goof Studio"],
      ["Go to Customize AI", "Customize AI"],
      ["Go to Needs attention", "Needs attention"],
      ["Go to Settings", "Settings"],
    ];
    for (const width of [480, 900, 1024]) {
      await desktop.rpc("ui.resize", { width, height: 700 });
      const narrow = await settledViewport("Rune UI layout settles at " + width);
      assert(narrow.viewport.width === width, "the headless window resizes to " + width);
      if (width < 760) {
        assert(narrow.texts.join("\n").includes("Customize") && narrow.texts.join("\n").includes("Settings"), "the compact top navigation is shown in a narrow window");
      }
      for (const [label, expected] of screens) {
        const view = await showAtWidth(label, expected);
        assert(view.screen === expected && view.viewport.right <= view.viewport.width + 0.5, expected + " fits the " + width + " px window");
      }
      await desktop.rpc("ui.key", { key: "cmd+p" });
      const narrowPalette = await waitFor(async () => {
        const current = await snapshot(120);
        return current.palette === true && current.viewport.right <= current.viewport.width + 0.5 ? current : null;
      }, { timeout: 5000, interval: 100, label: "narrow palette fits " + width });
      assert(narrowPalette.palette === true && narrowPalette.viewport.right <= width + 0.5, "the command palette fits the " + width + " px window");
      await desktop.rpc("ui.key", { key: "Escape" });
      const settled = await settledViewport("Rune UI closes the narrow palette at " + width);
      assert(settled.palette === false, "Escape closes the narrow palette");
    }

    await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    const restored = await settledViewport("Rune UI restores the wide layout");
    assert(restored.viewport.right <= 1280.5 && restored.texts.join("\n").includes("Dashboard"), "resizing back restores the sidebar layout");

    const oldQuit = await desktop.rpc("ui.key", { key: "cmd+q" });
    assert(oldQuit.shell === null, "the replaced quit shortcut does not close the window");
    const quit = await desktop.rpc("ui.key", { key: "cmd+x" });
    assert(quit.shell === "Quit", "the configured quit shortcut closes the window");
    const stoppedUi = await desktop.rpc("ui.stop");
    assert(stoppedUi.stopped === true, "the headless Rune UI stops cleanly");
  } finally {
    await desktop.close();
  }
}

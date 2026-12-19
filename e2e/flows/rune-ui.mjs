import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, sha256Hex, waitFor } from "../lib/util.mjs";
import { buildZip, readZip } from "../lib/zip.mjs";

export default async function run() {
  const desktop = await startDesktop();
  try {
    await desktop.rpc("settings.set", { key: "ui.shortcut.palette", value: "mod+p" });
    await desktop.rpc("settings.set", { key: "ui.shortcut.quit", value: "mod+x" });
    const initial = await desktop.rpc("ui.start");
    assert(initial.screen === "Dashboard" && initial.palette === false, "the headless Rune UI starts on the dashboard");

    const snapshot = async (waitMs = 120) => desktop.rpc("ui.snapshot", { waitMs });
    const waitSnapshot = (predicate, label, timeout = 12000) =>
      waitFor(async () => {
        const current = await snapshot();
        return predicate(current) ? current : null;
      }, { timeout, interval: 100, label });
    const clickWait = async (target, predicate, label, timeout = 12000) => {
      await desktop.rpc("ui.click", { target });
      return waitSnapshot(predicate, label, timeout);
    };
    const assertA11y = (snap, label) => {
      assert(snap.a11y && Array.isArray(snap.a11y.issues), label + " exposes the Rune a11y audit");
      assert(snap.a11y.unnamedInteractive.length === 0, label + " names every interactive control: " + JSON.stringify(snap.a11y.unnamedInteractive.slice(0, 5)));
      const unnamed = snap.a11y.issues.filter((issue) => issue.rule === "unnamed-control");
      assert(unnamed.length === 0, label + " has no unnamed-control audit issues: " + JSON.stringify(unnamed.slice(0, 5)));
    };

    const loaded = await waitSnapshot((snap) => snap.goofs.length >= 2, "Rune UI bridge initial snapshot");
    assert(loaded.goofs.some((goof) => goof.id === "chat-chaos-meter" && goof.origin === "curated" && goof.readOnly), "the Rune UI lists curated goofs as read-only");
    assert(Array.isArray(loaded.elements) && loaded.elements.length > 0, "the snapshot carries structured element rows");
    const libraryRow = loaded.elements.find((element) => element.role === "button" && element.name === "Library");
    assert(libraryRow && libraryRow.path && Array.isArray(libraryRow.rect) && libraryRow.focusable === true && libraryRow.disabled === false, "element rows carry stable selectors, roles and state");
    assert(loaded.a11y && Array.isArray(loaded.a11y.issues) && loaded.a11y.issues.length === 0, "the snapshot carries a clean structured a11y audit");
    assert(loaded.texts.join("\n").includes("Goofs Factory") && loaded.texts.join("\n").includes("Library"), "the Rune runtime renders the window chrome and sidebar");
    assert(loaded.texts.join("\n").includes("Hello! Ask me to create something for you"), "the dashboard shows the turtle hero prompt");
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

    await desktop.rpc("goofs.edit", { goofId: "chat-chaos-meter" });
    const compiledPanel = await desktop.rpc("panel.compile", { goofId: "chat-chaos-meter" });
    assert(compiledPanel.status === "active" && compiledPanel.needsConsent === false, "a workspace panel activates with its goof without a consent step");
    await desktop.rpc("ui.key", { key: "cmd+p" });
    await waitSnapshot((snap) => snap.palette === true ? snap : null, "palette opens to reload panels");
    await desktop.rpc("ui.setInput", { key: "palette", value: "Reload the panels" });
    await waitSnapshot((snap) => snap.paletteQuery === "Reload the panels" && snap.paletteLabel === "Reload the panels" ? snap : null, "palette filters to reload panels");
    await desktop.rpc("ui.key", { key: "Enter" });
    await waitSnapshot((snap) => snap.palette === false ? snap : null, "reloading panels closes the palette");

    const studio = await clickWait("Live Meter", (snap) => snap.screen === "Goof Studio" && snap.focus.instanceId === "ui-ccm" && snap.focus.goofId === "chat-chaos-meter", "clicking a live instance opens its control surface");
    assert(studio.texts.includes("Control panel") && studio.texts.includes("Ask for a change"), "the Studio shows the control panel and the change card");
    assert(studio.texts.join("\n").includes("Chat Chaos Meter"), "the Studio renders the active panel immediately");
    assert(!studio.texts.join("\n").includes("This goof includes a control panel.") && !studio.texts.includes("Apply panel"), "the Studio asks for no separate panel consent");
    assert(studio.elements.some((element) => element.role === "button" && element.name === "Reset"), "the active panel exposes its controls");
    assertA11y(studio, "Studio");
    await desktop.rpc("ui.click", { target: "Reset" });
    const panelAction = await waitSnapshot((snap) => snap.toasts.some((toast) => ["Action applied", "Action queued"].includes(toast.title)) ? snap : null, "a panel action reaches the instance");
    assert(!panelAction.toasts.some((toast) => toast.title === "The action was refused"), "a panel action from the Studio is accepted");
    await desktop.rpc("ui.click", { target: "Dismiss" });
    await desktop.rpc("ui.click", { target: "Open overlay" });
    const overlay = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Overlay ready" ? snap : null, "Studio open overlay notice");
    assert(overlay.toast.detail.includes("/obs/ui-ccm"), "opening the overlay in test mode reports its URL without spawning a browser");
    await desktop.rpc("ui.click", { target: "Dismiss" });

    await desktop.rpc("ui.click", { target: "key:alerts-toggle" });
    const alertsOpen = await waitSnapshot((snap) => snap.alertsOpen === true ? snap : null, "alerts bell opens the popover");
    assert(alertsOpen.texts.includes("Alerts"), "the alerts popover renders its title");
    await desktop.rpc("ui.click", { target: "Close alerts" });
    await waitSnapshot((snap) => snap.alertsOpen === false ? snap : null, "alerts bell closes the popover");

    const oldPalette = await desktop.rpc("ui.key", { key: "cmd+k" });
    assert(oldPalette.palette === false, "the replaced shortcut no longer opens the command palette");
    const palette = await desktop.rpc("ui.key", { key: "cmd+p" });
    assert(palette.palette === true && palette.texts.join("\n").includes("Go to Settings"), "the configured Rune keyboard shortcut opens the command palette");
    assert(palette.paletteQuery === "" && palette.paletteSelected === 0 && palette.paletteResults > 1, "the palette opens with a clean query and the first row selected");
    assert(palette.focusedKey === "palette.input", "the palette autofocuses its search field");
    for (const group of ["Commands", "Goofs", "Instances", "Settings", "Integrations"]) {
      assert(palette.texts.includes(group), "the palette groups results including " + group);
    }
    assert(palette.texts.includes("New goof"), "the palette labels the create action New goof");
    assert(!palette.texts.join("\n").toLowerCase().includes("new session"), "the command palette has no session wording");
    assert(palette.paletteLabel === "Go to Dashboard", "the palette starts on its first command");
    const down = await desktop.rpc("ui.key", { key: "ArrowDown" });
    assert(down.paletteSelected === 1 && down.paletteLabel === "Go to Workbench", "ArrowDown moves the palette selection");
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
    const entered = await waitSnapshot((snap) => snap.palette === false && snap.screen === "Dashboard" ? snap : null, "Enter activates the selected palette result");
    assert(entered.paletteQuery === "", "the palette clears its query when it closes");
    const reopened = await desktop.rpc("ui.key", { key: "cmd+p" });
    assert(reopened.palette === true && reopened.paletteQuery === "" && reopened.paletteSelected === 0, "reopening the palette clears the old query and selection");
    const escaped = await desktop.rpc("ui.key", { key: "Escape" });
    assert(escaped.palette === false && escaped.screen === "Dashboard" && escaped.paletteQuery === "", "Escape closes the palette without navigating");
    assert(escaped.focusedKey !== "palette.input", "closing the palette releases its input focus");

    const openSettings = async (page) => {
      await desktop.rpc("ui.key", { key: "cmd+p" });
      await waitSnapshot((snap) => snap.palette === true ? snap : null, "palette opens for " + page);
      await desktop.rpc("ui.setInput", { key: "palette", value: "Settings: " + page });
      const picked = await waitSnapshot((snap) => snap.paletteQuery === "Settings: " + page && snap.paletteLabel === "Settings: " + page ? snap : null, "palette filters to Settings: " + page);
      assert(picked.paletteLabel === "Settings: " + page, "the palette selects Settings: " + page);
      await desktop.rpc("ui.key", { key: "Enter" });
      return waitSnapshot((snap) => snap.screen === "Settings" && snap.settingsPage === page && snap.palette === false ? snap : null, "Settings page " + page);
    };
    const settingsPages = [
      ["General", "Version"],
      ["Appearance", "Theme"],
      ["Shortcuts", "Command palette"],
      ["Twitch", "Channel"],
      ["OBS", "Manual connection"],
      ["AI service", "MiniMax"],
      ["TTS", "Current engine"],
      ["Library & Updates", "Library sync"],
      ["Extensions", "Install pack"],
      ["Local service", "Issue pairing code"],
      ["Workspace", "Profile"],
    ];
    for (const [page, snippet] of settingsPages) {
      const view = await openSettings(page);
      assert(view.texts.join("\n").includes(snippet), "Settings renders the " + page + " page");
      assertA11y(view, "Settings " + page);
    }
    const updatesPage = await openSettings("Library & Updates");
    assert(updatesPage.texts.includes("Updates") && updatesPage.texts.includes("Check updates"), "Library & Updates keeps sync and update actions on its own page");
    assert(!updatesPage.texts.includes("Language model"), "Settings renders only one page at a time");
    const ttsPage = await openSettings("TTS");
    assert(ttsPage.texts.includes("Install new TTS") && ttsPage.texts.includes("Managed"), "TTS settings expose the engine modes and the catalog action");
    const ttsCatalog = await clickWait("Install new TTS", (snap) => snap.ttsCatalogOpen === true ? snap : null, "TTS catalog opens");
    assert(ttsCatalog.texts.includes("Available TTS") && ttsCatalog.texts.includes("Lowest resources"), "the TTS catalog shows the sort controls");
    assert(ttsCatalog.tts.catalog[0].id === "piper-lessac-medium", "the default TTS order starts with the lightest model");
    assertA11y(ttsCatalog, "TTS catalog");
    await desktop.rpc("ui.click", { target: "Smallest download" });
    const ttsSize = await waitSnapshot((snap) => snap.ttsSort === "Smallest download" ? snap : null, "TTS catalog sorted by size");
    assert(ttsSize.tts.catalog[0].id === "kitten-tts-micro" && ttsSize.tts.catalog[0].sizeMb < ttsSize.tts.catalog[1].sizeMb, "sorting by smallest download puts the smallest model first");
    await desktop.rpc("ui.click", { target: "Fastest" });
    const ttsFast = await waitSnapshot((snap) => snap.ttsSort === "Fastest" ? snap : null, "TTS catalog sorted by speed");
    assert(ttsFast.tts.catalog[0].id === "piper-lessac-medium" && ttsFast.tts.catalog[0].rtf < ttsFast.tts.catalog[1].rtf, "sorting by fastest puts the lowest real-time factor first");
    await desktop.rpc("ui.click", { target: "Lowest resources" });
    const ttsResources = await waitSnapshot((snap) => snap.ttsSort === "Lowest resources" ? snap : null, "TTS catalog sorted by resources");
    assert(ttsResources.tts.catalog[0].id === "piper-lessac-medium" && ttsResources.tts.catalog[0].ramMb < ttsResources.tts.catalog[1].ramMb, "sorting by resources puts the lightest memory use first");
    await desktop.rpc("ui.click", { target: "Open download page KittenTTS Micro" });
    const ttsLink = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Download page ready" ? snap : null, "TTS external download link notice");
    assert(ttsLink.toast.detail.includes("huggingface.co/KittenML/kitten-tts-micro-0.8"), "the TTS download link opens the model page");
    await desktop.rpc("ui.click", { target: "Dismiss" });
    await desktop.rpc("ui.click", { target: "Back to TTS" });
    const ttsBack = await waitSnapshot((snap) => snap.ttsCatalogOpen === false && snap.settingsPage === "TTS" ? snap : null, "TTS catalog returns to the TTS page");
    assert(ttsBack.texts.includes("Current engine"), "Back to TTS restores the TTS page");
    const aiPage = await openSettings("AI service");
    const aiText = aiPage.texts.join("\n");
    assert(aiText.includes("MiniMax") && aiText.includes("DeepSeek-Flash"), "AI service shows the fixed MiniMax DeepSeek-Flash provider and model");
    assert(aiText.includes("No MiniMax API key is stored yet"), "AI service reports MiniMax key availability without a stored key");
    assert(!aiText.includes("Models, provider keys and reasoning stay on the server"), "AI service does not claim language model calls stay on the server");
    assert(!aiPage.elements.some((element) => element.role === "button" && ["OpenAI", "Anthropic", "OpenRouter", "gpt-4o-mini"].includes(element.name)), "AI service offers no alternate LLM provider or model selection");
    assert(aiPage.texts.includes("Sign out"), "AI service exposes the separate server account actions");
    await desktop.rpc("ui.click", { target: "Sign out" });
    const signOutConfirm = await waitSnapshot((snap) => snap.confirm && snap.confirm.title.includes("Sign out") ? snap : null, "Sign out confirmation");
    assert(signOutConfirm.toasts.filter((toast) => toast.title === "Signed out").length === 0, "Sign out waits for confirmation before sending the command");
    await desktop.rpc("ui.click", { target: "Cancel" });
    await waitSnapshot((snap) => snap.confirm === null ? snap : null, "Sign out confirmation cancelled");
    await desktop.rpc("ui.click", { target: "Sign out" });
    await waitSnapshot((snap) => snap.confirm && snap.confirm.label === "Confirm sign out" ? snap : null, "Sign out confirmation reopened");
    await desktop.rpc("ui.click", { target: "Confirm sign out" });
    const signedOut = await waitSnapshot((snap) => snap.confirm === null && snap.toast && snap.toast.title === "Signed out" ? snap : null, "Sign out confirmed", 15000);
    assert(signedOut.screen === "Settings" && signedOut.toast.title === "Signed out", "confirming Sign out sends the command once");
    await desktop.rpc("ui.click", { target: "Dismiss" });

    const servicePage = await openSettings("Local service");
    assert(servicePage.texts.includes("Rotate instance key") || servicePage.texts.includes("Rotate install key"), "Local service exposes key rotation");
    const rotateTarget = servicePage.texts.includes("Rotate instance key") ? "Rotate instance key" : "Rotate install key";
    await desktop.rpc("ui.click", { target: rotateTarget });
    const rotateConfirm = await waitSnapshot((snap) => snap.confirm && snap.confirm.title.includes("Rotate") ? snap : null, "rotate key confirmation");
    assert(!rotateConfirm.toasts.some((toast) => toast.title === "Capability rotated"), "rotating a key waits for confirmation before sending the command");
    await desktop.rpc("ui.click", { target: "Cancel" });
    await waitSnapshot((snap) => snap.confirm === null ? snap : null, "rotate key cancelled");

    const library = await clickWait("role:button:Library", (snap) => snap.screen === "Library", "sidebar Library by role selector");
    assert(library.texts.includes("Import"), "Library exposes the import action");
    const importOpen = await clickWait("Import", (snap) => snap.texts.includes("Import a goof") ? snap : null, "Library opens the import form");
    assert(importOpen.texts.includes("Import goof"), "Library import form exposes the path action");
    assertA11y(importOpen, "Library");
    const exported = await desktop.rpc("goofs.export", { goofId: "chat-chaos-meter" });
    const packageEntries = readZip(Buffer.from(exported.bytesBase64, "base64")).map((entry) => ({ name: entry.name, data: Buffer.from(entry.data) }));
    const packageManifestEntry = packageEntries.find((entry) => entry.name === "manifest.json");
    const packageManifest = JSON.parse(packageManifestEntry.data.toString("utf8"));
    packageManifest.id = "ui-imported-goof";
    packageManifest.name = "UI Imported Goof";
    const authoringEntry = packageEntries.find((entry) => entry.name === "goof.json");
    const authoring = JSON.parse(authoringEntry.data.toString("utf8"));
    authoring.id = "ui-imported-goof";
    authoring.name = "UI Imported Goof";
    authoringEntry.data = Buffer.from(JSON.stringify(authoring, null, 2));
    const authoringMeta = packageManifest.files.find((file) => file.path === "goof.json");
    authoringMeta.digest = sha256Hex(authoringEntry.data);
    authoringMeta.sizeBytes = authoringEntry.data.length;
    packageManifestEntry.data = Buffer.from(JSON.stringify(packageManifest, null, 2));
    const packagePath = join(desktop.profile, "ui-import.goof");
    writeFileSync(packagePath, buildZip(packageEntries));
    const reviewImport = async () => {
      await desktop.rpc("ui.setInput", { key: "library.importPath", value: packagePath });
      await desktop.rpc("ui.click", { target: "Import goof" });
      return waitSnapshot((snap) => snap.pendingImport && snap.pendingImport.goofId === "ui-imported-goof" ? snap : null, "import review opens");
    };
    const review = await reviewImport();
    const reviewText = review.texts.join("\n");
    assert(reviewText.includes("Review import") && reviewText.includes("INTEGRATIONS") && reviewText.includes("twitch"), "the import review lists the integrations the goof uses");
    for (const permission of ["twitch.chat.read twitch/chat (allow)", "state.read state (allow)", "controls.update controls (allow)"]) {
      assert(reviewText.includes(permission), "the import review lists capability " + permission);
    }
    assert(review.elements.some((element) => element.role === "button" && element.name === "Approve and add"), "the import review offers Approve and add");
    assert(review.elements.some((element) => element.role === "button" && element.name === "Decline"), "the import review offers Decline");
    await desktop.rpc("ui.click", { target: "Decline" });
    const declinedImport = await waitSnapshot((snap) => snap.toasts.some((toast) => toast.title === "Import declined") ? snap : null, "declining the import closes it");
    assert(!declinedImport.goofs.some((goof) => goof.id === "ui-imported-goof"), "declining an import adds no goof");
    await desktop.rpc("ui.click", { target: "Dismiss" });
    await reviewImport();
    await desktop.rpc("ui.click", { target: "Approve and add" });
    const approvedImport = await waitSnapshot((snap) => snap.goofs.some((goof) => goof.id === "ui-imported-goof") ? snap : null, "approving the import installs the goof");
    assert(approvedImport.toasts.some((toast) => toast.title === "Import installed"), "approving an import installs it with one consent");
    assertA11y(approvedImport, "Library");

    const paletteGo = async (label, screen, timeout = 12000) => {
      await desktop.rpc("ui.key", { key: "cmd+p" });
      await waitSnapshot((snap) => snap.palette === true ? snap : null, "palette opens for " + label);
      await desktop.rpc("ui.setInput", { key: "palette", value: label });
      await waitSnapshot((snap) => snap.paletteQuery === label && snap.paletteLabel === label ? snap : null, "palette filters to " + label);
      await desktop.rpc("ui.key", { key: "Enter" });
      return waitSnapshot((snap) => snap.screen === screen && snap.palette === false ? snap : null, "palette navigates to " + label, timeout);
    };
    for (const page of ["Dashboard", "Library", "Goof Studio", "Settings"]) {
      await paletteGo("Go to " + page, page);
    }

    const settledViewport = async (label) => waitFor(async () => {
      const current = await snapshot(120);
      return current.viewport && current.viewport.right <= current.viewport.width + 0.5 ? current : null;
    }, { timeout: 5000, interval: 100, label });

    const showAtWidth = async (label, expected) => {
      await desktop.rpc("ui.key", { key: "cmd+p" });
      await waitSnapshot((snap) => snap.palette === true ? snap : null, "palette opens for " + label);
      await desktop.rpc("ui.setInput", { key: "palette", value: "Go to " + label });
      await waitSnapshot((snap) => snap.paletteQuery === "Go to " + label && snap.paletteLabel === "Go to " + label ? snap : null, "palette filters to Go to " + label);
      await desktop.rpc("ui.key", { key: "Enter" });
      return waitFor(async () => {
        const current = await snapshot(120);
        return current.screen === expected && current.palette === false && current.viewport.right <= current.viewport.width + 0.5 ? current : null;
      }, { timeout: 5000, interval: 100, label: label + " at narrow width" });
    };

    for (const width of [480, 900, 1024]) {
      await desktop.rpc("ui.resize", { width, height: 700 });
      const narrow = await settledViewport("Rune UI layout settles at " + width);
      assert(narrow.viewport.width === width, "the headless window resizes to " + width);
      if (width < 760) {
        assert(narrow.texts.join("\n").includes("Dashboard") && narrow.texts.join("\n").includes("Settings"), "the compact navigation is shown in a narrow window");
      }
      for (const page of ["Dashboard", "Library", "Goof Studio", "Settings"]) {
        const view = await showAtWidth(page, page);
        assert(view.screen === page && view.viewport.right <= view.viewport.width + 0.5, page + " fits the " + width + " px window");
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

    await desktop.rpc("ui.key", { key: "cmd+n" });
    const shortcutNew = await waitSnapshot((snap) => snap.screen === "Dashboard" ? snap : null, "mod+n opens the Dashboard");
    assert(shortcutNew.screen === "Dashboard", "mod+n opens the Dashboard");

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

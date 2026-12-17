import { readFileSync, writeFileSync } from "node:fs";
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

    const loaded = await waitSnapshot((snap) => snap.goofs.length >= 3, "Rune UI bridge initial snapshot");
    assert(loaded.goofs.some((goof) => goof.id === "chat-chaos-meter" && goof.origin === "curated" && goof.readOnly), "the Rune UI lists curated goofs as read-only");
    assert(loaded.texts.join("\n").includes("Goofs Factory") && loaded.texts.join("\n").includes("Library"), "the Rune runtime renders the window chrome and sidebar");
    assert(loaded.attention.length === 0, "curated goofs without a local generated manifest do not flood attention");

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
    assert(!palette.texts.includes("New session"), "the command palette has no duplicate New session command");
    assert(palette.texts.includes("New goof"), "the command palette labels the create action New goof");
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
    }
    const updatesPage = await clickWait("Server & Updates", (snap) => snap.settingsPage === "Server & Updates", "Settings Server & Updates");
    assert(updatesPage.texts.includes("Server account") && updatesPage.texts.includes("Check updates"), "Server & Updates keeps sync and update actions on its own page");
    assert(!updatesPage.texts.includes("Language model"), "Settings renders only one page at a time");

    const dashboard = await clickWait("Dashboard", (snap) => snap.screen === "Dashboard", "sidebar Dashboard");
    assert(dashboard.texts.includes("Manage OBS") && dashboard.texts.includes("Manage Twitch"), "Dashboard shows compact integration jumps");
    await desktop.rpc("ui.click", { target: "Stop" });
    const stopped = await waitSnapshot((snap) => snap.instances.every((instance) => instance.id !== "ui-ccm" || instance.status === "stopped"), "Dashboard stop action");
    assert(stopped.screen === "Dashboard", "stopping an instance keeps the Dashboard open");
    await desktop.rpc("ui.click", { target: "Start" });
    await waitSnapshot((snap) => snap.instances.some((instance) => instance.id === "ui-ccm" && instance.status === "running"), "Dashboard start action");
    await desktop.rpc("ui.click", { target: "Open overlay" });
    await waitSnapshot((snap) => snap.toast && snap.toast.title === "Overlay ready", "Dashboard open overlay notice");
    await desktop.rpc("ui.click", { target: "Dismiss" });

    const library = await clickWait("Library", (snap) => snap.screen === "Library", "sidebar Library");
    assert(library.texts.includes("Open overlay") && library.texts.includes("Stop"), "Library cards expose live actions and a running state");
    await desktop.rpc("ui.click", { target: "Stop" });
    await waitSnapshot((snap) => snap.instances.every((instance) => instance.id !== "ui-ccm" || instance.status === "stopped"), "Library stop action");
    await desktop.rpc("ui.click", { target: "Run" });
    await waitSnapshot((snap) => snap.instances.some((instance) => instance.id === "ui-ccm" && instance.status === "running"), "Library Run action");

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
    for (const width of [480, 900]) {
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

import { startDesktop } from "../lib/desktop.mjs";
import { assert, waitFor } from "../lib/util.mjs";

export default async function run() {
  const desktop = await startDesktop();
  try {
    await desktop.rpc("settings.set", { key: "ui.shortcut.palette", value: "mod+p" });
    await desktop.rpc("settings.set", { key: "ui.shortcut.quit", value: "mod+x" });
    const initial = await desktop.rpc("ui.start");
    assert(initial.screen === "Dashboard" && initial.palette === false, "the headless Rune UI starts on the dashboard");

    const loaded = await waitFor(async () => {
      const snapshot = await desktop.rpc("ui.snapshot", { waitMs: 100 });
      return snapshot.goofs.length >= 3 ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "Rune UI bridge initial snapshot" });
    assert(loaded.goofs.some((goof) => goof.id === "chat-chaos-meter" && goof.origin === "curated" && goof.readOnly), "the Rune UI lists curated goofs as read-only");
    assert(loaded.texts.join("\n").includes("Goofs Factory") && loaded.texts.join("\n").includes("Library"), "the Rune runtime renders the window chrome and sidebar");

    const created = await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "ui-ccm" });
    await desktop.rpc("instances.start", { instanceId: created.id });
    await desktop.rpc("instances.event", { instanceId: created.id, event: { type: "chat", user: "alice", text: "!chaos 50" } });
    const live = await waitFor(async () => {
      const snapshot = await desktop.rpc("ui.snapshot", { waitMs: 120 });
      const instance = snapshot.instances.find((row) => row.id === "ui-ccm");
      return instance && instance.status === "running" && instance.state?.meter === 50 ? snapshot : null;
    }, { timeout: 8000, interval: 150, label: "Rune UI realtime instance state" });
    assert(live.instances.find((row) => row.id === "ui-ccm").state.commands === 1, "the Rune UI reflects runtime events through the bridge");

    const oldPalette = await desktop.rpc("ui.key", { key: "cmd+k" });
    assert(oldPalette.palette === false, "the replaced shortcut no longer opens the command palette");
    const palette = await desktop.rpc("ui.key", { key: "cmd+p" });
    assert(palette.palette === true && palette.texts.join("\n").includes("Go to Settings"), "the configured Rune keyboard shortcut opens the command palette");
    const settings = await desktop.rpc("ui.click", { target: "Go to Settings" });
    assert(settings.screen === "Settings" && settings.palette === false, "clicking a palette entry navigates the Rune UI");
    const settingsText = settings.texts.join("\n");
    assert(settingsText.includes("Server account") && settingsText.includes("Local service"), "the Rune Settings screen renders its real cards");
    assert(settingsText.includes("Shortcuts") && settingsText.includes("Command palette"), "the Rune Settings screen renders editable shortcuts");

    const library = await desktop.rpc("ui.click", { target: "Library" });
    assert(library.screen === "Library", "clicking the sidebar navigates to the library");
    const shortcut = await desktop.rpc("ui.key", { key: "cmd+," });
    assert(shortcut.screen === "Settings", "the Rune Settings shortcut works through the input path");

    const oldQuit = await desktop.rpc("ui.key", { key: "cmd+q" });
    assert(oldQuit.shell === null, "the replaced quit shortcut does not close the window");
    const quit = await desktop.rpc("ui.key", { key: "cmd+x" });
    assert(quit.shell === "Quit", "the configured quit shortcut closes the window");
    const stopped = await desktop.rpc("ui.stop");
    assert(stopped.stopped === true, "the headless Rune UI stops cleanly");
  } finally {
    await desktop.close();
  }
}

import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, assertFieldCentered, assertNoOverflow, sha256Hex, waitFor } from "../lib/util.mjs";
import { buildZip, readZip } from "../lib/zip.mjs";

const button = (snap, name) => snap.elements.find(e => e.role === "button" && e.name === name && !e.disabled);
const dialog = (snap, name) => snap.elements.find(e => e.role === "dialog" && e.name === name);

async function openRunning(desktop, snap, name) {
  const strip = snap.elements.find(e => e.key === "return-live");
  assert(strip, "the title bar links to the running goof");
  if (snap.instances.filter(i => i.status === "running").length === 1) {
    assertEqual(strip.name, name, "the single-run shortcut names its target");
    await desktop.rpc("ui.click", { target: "key:return-live" });
    return;
  }
  assertEqual(strip.name, "Running goofs", "multiple runs share a switcher");
  const list = await desktop.rpc("ui.click", { target: "key:return-live" });
  const menu = dialog(list, "Running goofs");
  const item = button(list, name);
  assert(menu && item?.path.startsWith(menu.path + "/"), "the run switcher lists " + name);
  await desktop.rpc("ui.click", { target: "path:" + item.path });
}

// Seeds an OBS stream stop Studio and opens a manual review candidate. It runs on an
// already started UI and is safe on an already seeded profile.
export async function checkManualReview(desktop) {
  const snapshot = async (waitMs = 120) => desktop.rpc("ui.snapshot", { waitMs });
  const waitSnapshot = (predicate, label, timeout = 12000) =>
    waitFor(async () => {
      const current = await snapshot();
      return predicate(current) ? current : null;
    }, { timeout, interval: 100, label });

  const stopFixture = join(repoRoot, "e2e", "fixtures", "obs-stream-stop");
  const stopWorkspace = join(desktop.profile, "workspace", "goofs", "obs-stream-stop");
  mkdirSync(stopWorkspace, { recursive: true });
  cpSync(stopFixture, stopWorkspace, { recursive: true });
  const stopValidation = await desktop.rpc("goofs.validate", { goofId: "obs-stream-stop" });
  assert(stopValidation.ok === true && stopValidation.status === "ready", "the OBS stream stop fixture validates");

  await desktop.rpc("obs.connect", {});
  const existing = (await desktop.rpc("instances.list")).instances.find((row) => row.id === "ui-stream-stop");
  if (!existing) {
    await desktop.rpc("instances.create", { goofId: "obs-stream-stop", id: "ui-stream-stop", name: "UI Stream Stop" });
  }
  if (!existing || existing.status !== "running") {
    await desktop.rpc("instances.start", { instanceId: "ui-stream-stop" });
  }
  const live = await waitSnapshot(
    (snap) => snap.instances.some((row) => row.id === "ui-stream-stop" && row.status === "running") ? snap : null,
    "the manual review instance is running"
  );
  if (!(live.screen === "Goof Studio" && live.workspace === "Live" && live.focus?.instanceId === "ui-stream-stop")) {
    await openRunning(desktop, live, "UI Stream Stop");
  }
  await waitSnapshot(
    (snap) => snap.screen === "Goof Studio" && snap.focus?.instanceId === "ui-stream-stop" && button(snap, "Live options"),
    "the manual review instance opens its Studio"
  );

  const installed = async () =>
    (await desktop.rpc("goofs.list")).goofs.find((goof) => goof.id === "obs-stream-stop")?.version ?? null;
  const versionBefore = await installed();

  const report = stopValidation.report;
  report.requiresReset = true;
  const sample = report.preview.states[0];
  const blank = { ...sample, label: "Idle", overlay: { ...sample.overlay, visiblePixels: 0 }, errors: [], console: [] };
  report.preview.states = [blank, { ...blank, label: "Winner", overlay: { ...blank.overlay, visiblePixels: 50 } },
    { ...blank, label: "With errors", errors: ["Preview diagnostic"] }];
  const root = join(desktop.profile, "manual-review");
  const manual = { id: "review", goofId: "obs-stream-stop", kind: "regeneration", status: "ready",
    createdAt: Date.now(), root, source: root, scratch: root, artifacts: root, report };
  await desktop.rpc("settings.set", { key: "goof.candidate.review", value: JSON.stringify(manual) });
  await desktop.rpc("settings.set", { key: "goof.candidates.obs-stream-stop", value: JSON.stringify([manual.id]) });
  await desktop.rpc("ui.click", { target: "key:studio-options" });
  await desktop.rpc("ui.click", { target: "role:button:Ask for a change" });
  const gallery = await waitSnapshot(s => s.screen === "Workbench" && s.texts.includes("Review the change") ? s : null, "manual review opens");
  assert(gallery.texts.includes("Stop every running copy of this goof and finish saving before resetting progress.") &&
    gallery.elements.some(e => e.role === "button" && e.name === "Accept" && e.disabled),
    "a review that resets progress cannot replace a live copy");
  assert(gallery.texts.includes("1 transparent preview state hidden") && !gallery.texts.includes("Idle"), "clean transparent captures collapse");
  assert(gallery.texts.includes("Open preview Winner") && gallery.texts.includes("Preview diagnostic"), "visible frames and diagnostics remain available");

  // Winner is the second captured state; hiding the transparent first state must not renumber it.
  const winner = gallery.elements.find((element) => element.role === "button" && element.name === "Open preview Winner");
  assert(winner, "the manual review offers the Winner preview action");
  const digest = (report.treeSha256 ?? "").slice(0, 12);
  const previewPath = join(root, "previews", (digest || "state") + "-1.png");
  const toastIds = gallery.toasts.map((toast) => toast.id);
  const clicked = await desktop.rpc("ui.click", { target: "path:" + winner.path });
  await waitFor(() => existsSync(previewPath), { timeout: 5000, label: "the Winner preview keeps its original index" });
  const added = clicked.toasts.filter((toast) => !toastIds.includes(toast.id));
  assert(!added.some((toast) => toast.level === "success"), "opening a preview shows no success toast: " + JSON.stringify(added));
  assertEqual(await installed(), versionBefore, "opening the review leaves the installed version unchanged");
  const db = new DatabaseSync(join(desktop.profile, "goofs.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("goof.candidates.obs-stream-stop");
    assert(JSON.parse(row?.value ?? "[]").includes(manual.id), "opening the review keeps the original candidate index");
  } finally {
    db.close();
  }
  await desktop.rpc("ui.click", { target: "role:button:Back to Studio" });
  await waitSnapshot(s => s.screen === "Goof Studio" && s.focus.instanceId === "ui-stream-stop" &&
    s.workspace === "Live" && s.texts.includes("Live controls"), "return to the selected instance in Live");
  return gallery;
}

async function checkLargeProfile() {
  const desktop = await startDesktop();
  try {
    const target = { instanceId: "last-throw" };
    await desktop.rpc("instances.create", { goofId: "tomato-throw", id: target.instanceId, name: "Last throw" });
    const data = new DatabaseSync(join(desktop.profile, "goofs.db"));
    try {
      data.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<64)
        INSERT INTO instances (id, goof_id, name, status, state_json, state_fingerprint, created_at, updated_at)
        SELECT 'older-'||i, goof_id, 'Older '||i, 'stopped', state_json, state_fingerprint, i, i
        FROM instances CROSS JOIN n WHERE id='last-throw'`);
    } finally { data.close(); }
    const manifest = JSON.parse(readFileSync(join(repoRoot, "e2e", "fixtures", "chat-identity", "goof.json")));
    for (let i = 0; i < 200; i++) {
      const id = "earlier-" + i;
      const dir = join(desktop.profile, "workspace", "goofs", id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "goof.json"), JSON.stringify({ ...manifest, id, name: "Earlier " + i }));
    }
    await desktop.rpc("instances.start", target);
    await desktop.rpc("ui.start");
    const ready = await waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot", { waitMs: 120 });
      return s.goofs.length >= 200 && s.instances.length >= 64 ? s : null;
    }, { label: "large Library and saved runs", timeout: 20000 });
    assert(button(ready, "Last throw") && button(ready, "Stop live goof"),
      "older saves cannot push a running goof out of the title bar");
    await desktop.rpc("ui.click", { target: "role:button:Stop live goof" });
    await waitFor(async () => (await desktop.rpc("instances.get", target)).status === "stopped",
      { label: "Stop reaches the newest run" });
    await desktop.rpc("ui.key", { key: "cmd+k" });
    await desktop.rpc("ui.setInput", { key: "palette", value: "Start Last throw" });
    const start = await waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot", { waitMs: 120 });
      return s.instances.some(i => i.id === target.instanceId && i.status === "stopped") ? s : null;
    }, { label: "newest run stopped" });
    assert(start.paletteLabel === "Start Last throw", "a goof past the 200th name can still resume from search");
    await desktop.rpc("ui.key", { key: "Enter" });
    await waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot", { waitMs: 120 });
      return s.focus.instanceId === target.instanceId && button(s, "Stop live goof") && button(s, "Throw tomato");
    }, { label: "search resumes the right run with its controls", timeout: 20000 });
  } finally { await desktop.close(); }
}

export default async function run() {
  await checkLargeProfile();
  const desktop = await startDesktop();
  try {
    await desktop.rpc("settings.set", { key: "ui.shortcut.palette", value: "mod+p" });
    await desktop.rpc("settings.set", { key: "ui.shortcut.quit", value: "mod+x" });
    const initial = await desktop.rpc("ui.start");
    assert(initial.screen === "Dashboard" && initial.palette === false, "the headless Rune UI starts on the dashboard");
    assert((await desktop.rpc("ui.dragTitlebar")).drag, "dragging the dashboard titlebar requests a window move");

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
    const key = chord => desktop.rpc("ui.key", { key: chord });
    const guardDialog = async (snap, name) => {
      assert(dialog(snap, name), name + " opens as a dialog");
      for (const chord of ["cmd+p", "cmd+n", "cmd+,"]) {
        const after = await key(chord);
        assert(!after.palette && after.screen === snap.screen && dialog(after, name), name + " blocks " + chord);
      }
    };
    const assertA11y = (snap, label) => {
      assert(snap.a11y && Array.isArray(snap.a11y.issues), label + " exposes the Rune a11y audit");
      assert(snap.a11y.unnamedInteractive.length === 0, label + " names every interactive control: " + JSON.stringify(snap.a11y.unnamedInteractive.slice(0, 5)));
      const unnamed = snap.a11y.issues.filter((issue) => issue.rule === "unnamed-control");
      assert(unnamed.length === 0, label + " has no unnamed-control audit issues: " + JSON.stringify(unnamed.slice(0, 5)));
    };

    const loaded = await waitSnapshot(s => button(s, "Open Tomato Throw") && s.goofs.some(g => g.id === "chat-chaos-meter"), "Rune UI bridge initial snapshot");
    assert(loaded.goofs.some((goof) => goof.id === "chat-chaos-meter" && goof.origin === "curated" && goof.readOnly), "the Rune UI lists curated goofs as read-only");
    assert(Array.isArray(loaded.elements) && loaded.elements.length > 0, "the snapshot carries structured element rows");
    const libraryRow = loaded.elements.find((element) => element.role === "button" && element.name === "Library");
    assert(libraryRow && libraryRow.path && Array.isArray(libraryRow.rect) && libraryRow.focusable === true && libraryRow.disabled === false, "element rows carry stable selectors, roles and state");
    assert(loaded.a11y && Array.isArray(loaded.a11y.issues) && loaded.a11y.issues.length === 0, "the snapshot carries a clean structured a11y audit");
    const nav = loaded.elements.find(e => e.role === "navigation" && e.name === "Main navigation");
    assert(nav && loaded.texts.includes("Goofs Factory") && ["Home", "Library", "Workbench"].every(name =>
      button(loaded, name)?.path.startsWith(nav.path + "/")), "Home, Library and Workbench share the top navigation");
    assert(button(loaded, "Settings") && !button(loaded, "Hide sidebar") && !button(loaded, "Show sidebar"),
      "Settings is directly accessible without a sidebar");
    assert(loaded.texts.includes("What should happen on stream?") && loaded.texts.includes("Send idea") &&
      loaded.elements.some(e => e.key === "dashboard-build" && e.name === "Send idea" && e.disabled), "the composer names its action and waits for an idea");
    assert(loaded.texts.includes("Or try one in private") && loaded.texts.includes("Try it") && !loaded.texts.includes("Your goofs"),
      "fresh Home offers a private example below the composer");
    assertA11y(loaded, "Dashboard");
    const draft = await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: "Launch fireworks for !boom" });
    assert(draft.elements.some(e => e.role === "button" && e.name === "Send idea" && !e.disabled), "typing enables Send idea");
    await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: "" });
    const compact = await desktop.rpc("ui.resize", { width: 900, height: 700 });
    const tomato = compact.elements.find(e => e.text === "Tomato Throw");
    assert(tomato && tomato.visible[3] >= tomato.rect[3] - 0.5, "the featured example title fits at 900 × 700");
    await desktop.rpc("ui.resize", { width: 1280, height: 800 });

    const freshLibrary = await clickWait("role:button:Library", s => s.screen === "Library", "fresh Library");
    assert(freshLibrary.texts.includes("Bundled examples") && !freshLibrary.texts.includes("Your goofs") &&
      button(freshLibrary, "Open Tomato Throw") && button(freshLibrary, "Open Chat Chaos Meter"), "Library groups the bundled examples before the first creation");
    await clickWait("role:button:Manage Tomato Throw", s => dialog(s, "Manage Tomato Throw"), "open the featured example menu");
    const details = await clickWait("role:button:Details", s => dialog(s, "Tomato Throw"), "inspect example origin");
    assert(details.texts.includes("Bundled") && !details.texts.includes("Created"), "the Home example is identified as bundled");
    await key("Escape");
    await clickWait("role:button:Home", s => s.screen === "Dashboard", "return to examples");
    await clickWait("role:button:Open Tomato Throw", s => s.workspace === "Configure" && button(s, "Skip for now"), "open the private example setup", 20000);
    await clickWait("role:button:Skip for now", s => s.rehearsal?.messages === 0 && s.texts.includes("Send example"), "rehearse with defaults", 20000);
    const tried = await clickWait("role:button:Send example", s => s.rehearsal?.messages === 1, "send a private example");
    assert(tried.instances.length === 0 && tried.creation.length === 0, "trying a bundled goof needs no live instance or creation job");
    await clickWait("role:button:Rehearsal options", s => s.texts.includes("End rehearsal"), "rehearsal controls");
    await clickWait("role:button:End rehearsal", s => !s.rehearsal, "end the private example");
    await clickWait("role:button:Home", s => s.screen === "Dashboard", "return from rehearsal");

    const created = await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "ui-ccm", name: "Live Meter" });
    await desktop.rpc("instances.start", { instanceId: created.id });
    await desktop.rpc("instances.event", { instanceId: created.id, event: { type: "chat", user: "alice", text: "!chaos 50" } });
    const live = await waitSnapshot((snap) => {
      const instance = snap.instances.find((row) => row.id === "ui-ccm");
      return instance && instance.status === "running" && instance.state?.meter === 50 ? snap : null;
    }, "Rune UI realtime instance state");
    assert(live.instances.find((row) => row.id === "ui-ccm").state.commands === 1, "the Rune UI reflects runtime events through the bridge");
    assert(button(live, "Live Meter")?.key === "return-live" && button(live, "Stop live goof"),
      "the title bar offers direct access to the single run and Stop");
    assert(live.texts.includes("Running") && live.texts.includes("Live controls") && !live.texts.includes("Or try one in private"),
      "Home features the running example without promising private rehearsal");

    const runCommand = async name => {
      await key("cmd+p");
      await desktop.rpc("ui.setInput", { key: "palette", value: name });
      await waitSnapshot(s => s.paletteLabel === name, name + " selected");
      await key("Enter");
    };
    await runCommand("Show all live chat");
    const opened = await waitSnapshot(s => !s.palette, "chat command leaves the palette");
    assert(opened.screen === "Goof Studio" && opened.focus.instanceId === created.id &&
      opened.elements.some(e => e.key === "studio.feed:ui-ccm:true"), "Show all live chat opens the run from Home");
    await runCommand("Show events only");
    await waitSnapshot(s => s.elements.some(e => e.key === "studio.feed:ui-ccm:false"), "hide chat on this run");
    for (const [user, text, count] of [["ZeroCommand", "!chaos 0", 2], ["ZeroChat", "chaos 0", 3]]) {
      const result = await desktop.rpc("instances.event", { instanceId: created.id, event: { type: "chat", user, text } });
      assertEqual([result.state.meter, result.state.commands], [50, count], "a zero command still updates the visible history");
      await waitSnapshot(s => s.texts.includes(user) && s.texts.includes("commands: " + count), "display a command with no meter change");
    }
    await clickWait("role:button:Home", s => s.screen === "Dashboard", "leave Live");
    await desktop.rpc("goofs.edit", { goofId: "chat-chaos-meter" });
    const compiledPanel = await desktop.rpc("panel.compile", { goofId: "chat-chaos-meter" });
    assert(compiledPanel.status === "active" && compiledPanel.needsConsent === false, "a workspace panel activates with its goof without a consent step");
    await desktop.rpc("ui.key", { key: "cmd+p" });
    await waitSnapshot((snap) => snap.palette === true ? snap : null, "palette opens to reload panels");
    await desktop.rpc("ui.setInput", { key: "palette", value: "Reload the panels" });
    await waitSnapshot((snap) => snap.paletteQuery === "Reload the panels" && snap.paletteLabel === "Reload the panels" ? snap : null, "palette filters to reload panels");
    await desktop.rpc("ui.key", { key: "Enter" });
    await waitSnapshot((snap) => snap.palette === false ? snap : null, "reloading panels closes the palette");

    const sibling = await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "aa-meter", name: "Other meter" });
    await desktop.rpc("instances.start", { instanceId: sibling.id });
    await desktop.rpc("instances.event", { instanceId: sibling.id, event: { type: "chat", user: "Bob", text: "!chaos 17" } });
    const runs = await waitSnapshot(s => button(s, "Running goofs") && s.instances.some(i => i.id === sibling.id && i.state.meter === 17), "both live meters reach the switcher");
    await openRunning(desktop, runs, "Live Meter");
    const studio = await waitSnapshot(s => s.screen === "Goof Studio" && s.workspace === "Live" && s.focus.instanceId === created.id &&
      s.focus.goofId === "chat-chaos-meter" && !dialog(s, "Running goofs"), "selecting a live instance opens its control surface");
    assert(studio.texts.includes("Live controls") && !studio.texts.includes("Ask for a change"), "Live separates operating controls from revisions");
    assert(studio.texts.join("\n").includes("Chat Chaos Meter"), "the Studio renders the active panel immediately");
    assert(!studio.texts.join("\n").includes("This goof includes a control panel.") && !studio.texts.includes("Apply panel"), "the Studio asks for no separate panel consent");
    assert(studio.elements.some((element) => element.role === "button" && element.name === "Reset"), "the active panel exposes its controls");
    assert(studio.texts.includes("Activity") && button(studio, "Events only") && studio.texts.some(t => t.includes("meter: 50")),
      "Live summarizes the command result without echoing free-form state");
    assert(!studio.texts.join("\n").includes('"meter":'), "Live activity renders readable rows instead of a raw state dump");
    assert(button(studio, "All") && studio.texts.includes("!chaos") && !studio.texts.join(" ").includes("!chaos 50"), "Live only shows the command name");
    assert((studio.twitchConnected && studio.texts.includes("Twitch connected")) ||
      (studio.texts.includes("Twitch needs access") && button(studio, "Reconnect Twitch")), "Live shows Twitch readiness or a reconnect action");
    assert(studio.texts.includes("OBS overlay") && button(studio, "Place overlay") &&
      (studio.obsConnected ? studio.texts.includes("OBS connected") : button(studio, "Connect OBS")), "overlay placement is separate from OBS control permissions");
    assertA11y(studio, "Studio");
    await desktop.rpc("twitch.emit", { kind: "chat", user: "LiveViewer", text: "hello from chat" });
    const events = await desktop.rpc("ui.snapshot",{waitMs:250});
    assert(!events.texts.includes("hello from chat"), "events only is the default");
    await desktop.rpc("ui.click", { target: "testid:live-chat-show" });
    await waitSnapshot(s => s.texts.includes("LiveViewer") && s.texts.includes("hello from chat"), "Twitch chat reaches Live");
    await desktop.rpc("ui.click", { target: "testid:live-chat-hide" });
    const chatHidden = await waitSnapshot(s => s.texts.includes("Activity") &&
      !s.texts.join(" ").includes("hello from chat") && !s.texts.includes("LiveViewer") &&
      s.elements.some(e => e.testId === "live-chat-show") ? s : null, "hiding chat removes its messages");
    assert(chatHidden.instances.find((row) => row.id === "ui-ccm").status === "running", "hiding chat leaves the live goof running");
    await desktop.rpc("ui.click", { target: "testid:live-chat-show" });
    await waitSnapshot(s => s.texts.includes("hello from chat") && button(s, "Events only"), "Live chat can be shown again");
    const options = await clickWait("key:studio-options", s => dialog(s, "Live options"), "Live options open");
    await guardDialog(options, "Live options");
    const permissions = await clickWait("role:button:Permissions", s => dialog(s, "Goof permissions"), "review Live permissions");
    assert(permissions.texts.includes("twitch.chat.read twitch/chat (allow)"), "Live cites the goof's actual permission");
    const reset = studio.panelShortcuts.find(row => row.action === "action.reset" && row.target === "live:ui-ccm");
    assert(reset, "the running meter has a Reset shortcut");
    const guarded = await key(reset.spec);
    assert(dialog(guarded, "Goof permissions") && !guarded.pending.some(k => k.includes("action.reset")), "a modal blocks live panel shortcuts");
    await key("Escape");
    await waitSnapshot(s => !s.elements.some(e => e.role === "dialog") && button(s, "Reset"), "Escape returns to operating controls");
    assertEqual((await desktop.rpc("instances.get", { instanceId: created.id })).state.meter, 50, "reviewing permissions leaves the live meter unchanged");
    await desktop.rpc("ui.click", { target: "role:button:Reset" });
    const panelAction = await waitSnapshot(s => s.texts.includes("Reset the meter") &&
      s.instances.find(i => i.id === created.id)?.state.meter === 0, "a panel action reaches the instance and its activity feed");
    assert(!panelAction.toasts.some(t => t.title === "Action applied"), "a successful action appears once, not over the controls");
    assert(!panelAction.toasts.some((toast) => toast.title === "The action was refused"), "a panel action from the Studio is accepted");
    assertEqual((await desktop.rpc("instances.get", { instanceId: created.id })).state.meter, 0, "Reset targets the selected instance");
    assertEqual((await desktop.rpc("instances.get", { instanceId: sibling.id })).state.meter, 17, "Reset leaves the alphabetically first sibling alone");
    await key("Escape");
    await desktop.rpc("instances.event", { instanceId: created.id, event: { type: "chat", user: "Ada", text: "!chaos 11" } });
    await clickWait("role:button:Home", s => button(s, "Open Chat Chaos Meter"), "Home offers the running meter");
    const chosen = await clickWait("role:button:Open Chat Chaos Meter", s => s.workspace === "Live" && button(s, "Reset") &&
      s.instances.find(i => i.id === created.id)?.state.meter === 11, "Home opens a running meter");
    const meterName = row => row.id === created.id ? "Live Meter" : "Other meter";
    const selected = chosen.instances.find(i => i.id === chosen.focus.instanceId);
    const remaining = chosen.instances.find(i => i.id !== chosen.focus.instanceId);
    assert(selected && remaining && chosen.panelShortcuts.length && chosen.panelShortcuts.every(k => k.target === "live:" + selected.id),
      "opening from a card pins one concrete live run");
    const meterPath = join(desktop.profile, "workspace", "goofs", "chat-chaos-meter", "goof.json");
    const originalMeter = readFileSync(meterPath, "utf8");
    const replacement = JSON.parse(originalMeter);
    replacement.version = "1.1.0";
    replacement.integrations = ["obs"];
    const viewPath = join(desktop.profile, "workspace", "goofs", "chat-chaos-meter", "view.tsx");
    const originalView = readFileSync(viewPath, "utf8");
    writeFileSync(viewPath, "export default function View() { return null; }");
    replacement.permissions = [{ action: "obs.stream.stop", resource: "obs/stream", effect: "allow" }];
    writeFileSync(meterPath, JSON.stringify(replacement));
    const readiness = await desktop.rpc("goofs.readiness", { instanceId: remaining.id });
    assert(readiness.status === "needs_regeneration" && readiness.reasons.includes("tree_changed"),
      "the replacement needs checking before another start");
    const stopped = await clickWait("role:button:Stop live goof", s =>
      s.instances.some(i => i.id === selected.id && i.status === "stopped") &&
      s.goofs.some(g => g.id === replacement.id && g.version === replacement.version), "stopping one meter refreshes the Library");
    assert(stopped.focus.instanceId === selected.id && !stopped.panelShortcuts.length && button(stopped, meterName(remaining)),
      "Stop keeps the stopped meter selected; its shortcuts cannot target a sibling");
    const noDispatch = await key(reset.spec);
    assert(!noDispatch.pending.some(k => k.includes("action.reset")), "the stopped run has no panel bindings");
    assert(button(stopped, stopped.obsConnected ? "Open OBS settings" : "Connect OBS") && !button(stopped, "Place overlay") && !stopped.texts.includes("OBS overlay"),
      "the stopped run checks the replacement before the next start");
    const nextAccess = await clickWait("key:review-permissions", s => dialog(s, "Goof permissions"), "review the next start");
    assert(nextAccess.texts.includes("obs.stream.stop obs/stream (allow)") && nextAccess.texts.includes("Stop the broadcast when armed.") &&
      !nextAccess.texts.includes("twitch.chat.read twitch/chat (allow)"), "before starting, review the replacement's requests");
    await key("Escape");
    const switched = await clickWait("key:return-live", s => s.focus.instanceId === remaining.id &&
      s.workspace === "Live" && button(s, "Reset"), "title bar reaches the remaining instance of the same goof");
    assert(!button(switched, "Open OBS settings") && button(switched, "Place overlay") &&
      !switched.texts.includes("Review the changed files in Workbench before starting.") &&
      (switched.texts.includes("Twitch connected") || button(switched, "Reconnect Twitch")),
      "the running meter keeps its own Twitch and overlay checks after a replacement");
    assertEqual(switched.instances.find(i => i.id === remaining.id).state.meter, remaining.state.meter,
      "the untouched sibling retains its score");
    const optionsAfterEdit = await clickWait("key:studio-options", s => dialog(s, "Live options"), "open the remaining run's options");
    assert(button(optionsAfterEdit, "Open overlay in browser") && button(optionsAfterEdit, "Set up OBS manually"),
      "Live options still open the running overlay even when the replacement has none");
    const pinned = await clickWait("role:button:Permissions", s => dialog(s, "Goof permissions"), "review the running meter after replacement");
    assert(pinned.goofs.some(g => g.id === replacement.id && g.version === replacement.version) &&
      pinned.texts.includes("twitch.chat.read twitch/chat (allow)") && pinned.texts.includes("Read chat.") &&
      !pinned.texts.includes("obs.stream.stop obs/stream (allow)") && !pinned.texts.includes("Stopping the stream requires one-shot arming in Live.") &&
      !pinned.instances.find(i => i.id === remaining.id).canArmStreamStop, "Live shows only the selected run's pinned access");
    await key("Escape");
    writeFileSync(meterPath, originalMeter);
    writeFileSync(viewPath, originalView);
    await runCommand("Open " + meterName(selected));
    await waitSnapshot(s => s.focus.instanceId === selected.id && button(s, "Start fresh"), "select stopped meter");
    await clickWait("key:mode:Rehearse", s => s.rehearsal?.goofId === "chat-chaos-meter", "private run before Start");
    await runCommand("Start " + meterName(selected));
    const startedAgain = await waitSnapshot(s => !s.rehearsal && s.workspace === "Live" && s.focus.instanceId === selected.id &&
      button(s, "Running goofs") && button(s, "Reset"), "palette Start opens the selected live controls");
    await openRunning(desktop, startedAgain, "Live Meter");
    await waitSnapshot(s => s.focus.instanceId === created.id && button(s, "Reset"), "return to the first meter");
    await desktop.rpc("instances.stop", { instanceId: sibling.id });
    await waitSnapshot(s => button(s, "Live Meter") && !button(s, "Running goofs"), "single live run left");
    await key("Escape");
    await clickWait("key:studio-options", s => dialog(s, "Live options"), "open overlay options");
    await desktop.rpc("ui.click", { target: "role:button:Open overlay in browser" });
    const overlay = await waitSnapshot((snap) => snap.toast && snap.toast.title === "Overlay ready" ? snap : null, "Studio open overlay notice");
    assert(overlay.toast.detail.includes("/obs/ui-ccm"), "opening the overlay in test mode reports its URL without spawning a browser");
    await desktop.rpc("ui.click", { target: "Dismiss" });

    await desktop.rpc("ui.click", { target: "key:alerts-toggle" });
    const alertsOpen = await waitSnapshot((snap) => snap.alertsOpen === true ? snap : null, "alerts bell opens the popover");
    assert(alertsOpen.texts.includes("Alerts"), "the alerts popover renders its title");
    await guardDialog(alertsOpen, "Alerts");
    await desktop.rpc("ui.click", { target: "Close alerts" });
    await waitSnapshot((snap) => snap.alertsOpen === false ? snap : null, "alerts bell closes the popover");

    const oldPalette = await desktop.rpc("ui.key", { key: "cmd+k" });
    assert(oldPalette.palette === false, "the replaced shortcut no longer opens the command palette");
    const palette = await desktop.rpc("ui.key", { key: "cmd+p" });
    assert(palette.palette === true && palette.texts.join("\n").includes("Go to Settings"), "the configured Rune keyboard shortcut opens the command palette");
    assert(palette.paletteQuery === "" && palette.paletteSelected === 0 && palette.paletteResults > 1, "the palette opens with a clean query and the first row selected");
    assert(palette.focusedKey === "palette.input", "the palette autofocuses its search field");
    await assertFieldCentered(desktop, "palette.input");
    for (const group of ["Commands", "Goofs", "Instances", "Settings", "Integrations"]) {
      assert(palette.texts.includes(group), "the palette groups results including " + group);
    }
    assert(palette.texts.includes("New goof"), "the palette labels the create action New goof");
    assert(!palette.texts.join("\n").toLowerCase().includes("new session"), "the command palette has no session wording");
    assert(palette.paletteLabel === "Go to Home", "the palette starts on its first command");
    const down = await desktop.rpc("ui.key", { key: "ArrowDown" });
    assert(down.paletteSelected === 1 && down.paletteLabel === "Go to Workbench", "ArrowDown moves the palette selection");
    const up = await desktop.rpc("ui.key", { key: "ArrowUp" });
    assert(up.paletteSelected === 0 && up.paletteLabel === "Go to Home", "ArrowUp moves the palette selection back");
    const end = await desktop.rpc("ui.key", { key: "End" });
    assert(end.paletteSelected === end.paletteResults - 1 && end.paletteLabel !== "Go to Home", "End selects the last palette result");
    const home = await desktop.rpc("ui.key", { key: "Home" });
    assert(home.paletteSelected === 0 && home.paletteLabel === "Go to Home", "Home selects the first palette result");
    const updates = await desktop.rpc("ui.setInput", { key: "palette", value: "updates" });
    assert(updates.paletteLabel === "Settings: Library & Updates", "a matching settings label outranks fuzzy Studio commands");
    const filtered = await desktop.rpc("ui.setInput", { key: "palette", value: "new goof" });
    assert(filtered.paletteQuery === "new goof" && filtered.paletteResults < palette.paletteResults && filtered.paletteResults >= 1, "typing filters the palette results");
    assert(filtered.paletteLabel === "New goof" && filtered.paletteSelected === 0, "the filtered palette selects the matching command");
    await desktop.rpc("ui.key", { key: "Enter" });
    const entered = await waitSnapshot((snap) => snap.palette === false && snap.screen === "Dashboard" ? snap : null, "Enter activates the selected palette result");
    assert(entered.paletteQuery === "", "the palette clears its query when it closes");
    const reopened = await desktop.rpc("ui.click", { target: "key:global-search" });
    assert(reopened.palette === true && reopened.paletteQuery === "" && reopened.paletteSelected === 0, "reopening the palette clears the old query and selection");
    const paletteGuard = await key("cmd+,");
    assert(paletteGuard.palette && paletteGuard.screen === "Dashboard", "the palette blocks Settings shortcuts");
    const escaped = await desktop.rpc("ui.key", { key: "Escape" });
    assert(escaped.palette === false && escaped.screen === "Dashboard" && escaped.paletteQuery === "", "Escape closes the palette without navigating");
    assert(escaped.focusedKey !== "palette.input", "closing the palette releases its input focus");
    await desktop.rpc("ui.key", { key: "cmd+p" });
    await waitSnapshot((snap) => snap.palette === true ? snap : null, "palette opens for instance actions");
    await desktop.rpc("ui.setInput", { key: "palette", value: "Copy overlay URL Live Meter" });
    await waitSnapshot((snap) => snap.paletteQuery === "Copy overlay URL Live Meter" && snap.paletteLabel === "Copy overlay URL Live Meter" ? snap : null, "the palette exposes overlay URL copying for a running instance");
    await desktop.rpc("ui.key", { key: "Escape" });
    await waitSnapshot((snap) => snap.palette === false ? snap : null, "instance action palette closes without running");

    const openSettings = async (page) => {
      await desktop.rpc("ui.key", { key: "cmd+p" });
      await waitSnapshot((snap) => snap.palette === true ? snap : null, "palette opens for " + page);
      await desktop.rpc("ui.setInput", { key: "palette", value: "Settings: " + page });
      const picked = await waitSnapshot((snap) => snap.paletteQuery === "Settings: " + page && snap.paletteLabel === "Settings: " + page ? snap : null, "palette filters to Settings: " + page);
      assert(picked.paletteLabel === "Settings: " + page, "the palette selects Settings: " + page);
      await desktop.rpc("ui.key", { key: "Enter" });
      return waitSnapshot((snap) => snap.screen === "Settings" && snap.settingsPage === page && snap.palette === false ? snap : null, "Settings page " + page);
    };
    const last = await openSettings("Workspace");
    assert(last.elements.some(e => e.key === "settings-Workspace" && e.visible[3] > 400), "direct navigation reaches the last section on first open");
    await clickWait("role:button:Home", s => s.screen === "Dashboard", "leave Settings");
    const settings = await key("cmd+,");
    assert(settings.screen === "Settings" && settings.settingsPage === "General", "mod+, opens Settings");
    assert(settings.texts.filter(t => t === "Profile").length === 1 && settings.texts.filter(t => t === "Server").length === 1,
      "the workspace lists profile and server details once");
    assert(!settings.texts.includes("Current scene") && !settings.texts.includes("Recording"),
      "disconnected OBS does not report unknown activity as off");
    const connections = await clickWait("key:integrations-toggle", s => dialog(s, "Connections"), "Settings shows connections");
    await guardDialog(connections, "Connections");
    await clickWait("role:button:Twitch settings", s => s.settingsPage === "Twitch" && !dialog(s, "Connections") &&
      s.texts.includes("Channel"), "Connections links to the Twitch settings");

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
      const top = view.elements.find(e => e.key === "settings-content").rect[1];
      const anchor = button(view, page).key.replace("nav-", "settings-");
      const section = view.elements.find(e => e.key === anchor);
      assert(section && Math.abs(section.rect[1] - top) < 2, page + " is aligned with the top of the scroll area");
      assertA11y(view, "Settings " + page);
    }
    const search = async value => {
      await desktop.rpc("ui.click", { target: "key:settings.search" });
      return desktop.rpc("ui.setInput", { key: "settings.search", value });
    };
    await openSettings("Shortcuts");
    const shortcut = "ui.shortcut.newGoof";
    const shortcutSaved = s => !s.elements.some(e => e.key === "save-" + shortcut);
    assert(shortcutSaved(settings), "saved shortcuts have no redundant save buttons");
    for (const value of ["mod+j", "mod+n"]) {
      const edited = await desktop.rpc("ui.setInput", { key: shortcut, value });
      assert(!shortcutSaved(edited), "editing a shortcut exposes its save action");
      await clickWait("key:save-" + shortcut, shortcutSaved, "saved shortcut matches the profile");
      const home = await key(value === "mod+n" ? "cmd+n" : "cmd+j");
      assert(home.screen === "Dashboard", "the saved shortcut opens the Home composer");
      await openSettings("Shortcuts");
    }
    const matches = await search("OBS address");
    assert(button(matches, "OBS: Address") && !button(matches, "OBS: Password"), "search matches section and control together");
    await key("Enter");
    const address = await waitSnapshot(s => s.settingsPage === "OBS" && s.focusedKey === "setting-Obs-Address", "Enter focuses the OBS address");
    const field = address.elements.find(e => e.key === address.focusedKey);
    assert(field.visible[3] === field.rect[3], "the found field is fully visible");
    const empty = await search("unmatched setting 555");
    assert(empty.texts.includes("No matching settings"), "empty results explain what happened");
    await key("Escape");
    await clickWait("role:button:General", s => s.settingsPage === "General", "section rail jumps to General");
    // Clicking an offscreen field wheels the document into view without using the rail.
    await clickWait("key:setting-Obs-Address", s => s.settingsPage !== "General" && s.focusedKey === "setting-Obs-Address", "the rail follows scrolling");
    await desktop.rpc("ui.resize", { width: 480, height: 700 });
    await search("theme");
    const compactJump = await clickWait("role:button:Appearance: Theme", s => s.settingsPage === "Appearance", "compact search jumps to Theme");
    assert(compactJump.elements.some(e => e.key === "setting-Appearance-Theme" && e.visible[3] > 0), "compact search exposes the control");
    await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    await openSettings("General");
    const russian = await clickWait("Русский", s => s.texts.includes("Язык"), "switch to Russian");
    assertA11y(russian, "Russian settings");
    const localized = await search("тема");
    assert(button(localized, "Внешний вид: Тема"), "search matches translated control names");
    await key("Escape");
    assert(russian.elements.some(e => e.role === "button" && e.name === "Главная"), "navigation has Russian accessible names");
    const workspace = await clickWait("role:button:Рабочая область", s => s.texts.includes("тест") && s.texts.includes("Рабочая область") &&
      s.texts.includes("Тестовый режим использует файловое хранилище и фиктивных поставщиков"), "Russian workspace mode");
    assert(!workspace.texts.includes("test"), "the test-mode badge is translated");
    const workbench = await clickWait("Мастерская", s => s.texts.includes("Опишите идею на Главной, а здесь проверьте и одобрите план сборки."), "Russian empty Workbench");
    assertEqual(workbench.elements.filter(e => e.role === "button" && e.name === "Новый гуф").length, 1, "one translated New goof action");
    assert(!button(workbench, "Недавние задачи"), "empty history stays hidden in Russian");
    const dashboard = await clickWait("role:button:Главная", s => s.texts.includes("Что устроим на стриме?"), "Russian Home");
    assert(dashboard.texts.includes("Отправить идею") && dashboard.elements.some(e => e.key === "dashboard-build" && e.name === "Отправить идею") &&
      dashboard.texts.includes("Или попробуйте пример без зрителей"), "the composer label, accessible name and private example heading are translated");
    const ruLibrary = await clickWait("role:button:Библиотека", s => s.screen === "Library", "Russian Library");
    assert(ruLibrary.texts.includes("Встроенные примеры") && ruLibrary.texts.includes("Tomato Throw") &&
      ruLibrary.texts.includes("Зрители могут забросать экран помидорами."), "bundled goofs keep names and translate descriptions and origin");
    await desktop.rpc("ui.key", { key: "cmd+p" });
    await waitSnapshot(s => s.palette, "Russian palette opens");
    await desktop.rpc("ui.setInput", { key: "palette", value: "Настройки: Общие" });
    await waitSnapshot(s => s.paletteLabel === "Настройки: Общие", "Russian command palette");
    await desktop.rpc("ui.key", { key: "Enter" });
    await waitSnapshot(s => !s.palette && s.texts.includes("Язык"), "Russian palette opens General");
    await clickWait("English", s => s.texts.includes("Language"), "restore English");
    const updatesPage = await openSettings("Library & Updates");
    assert(updatesPage.texts.includes("Updates") && updatesPage.texts.includes("Automatic updates are off for this build.") && !updatesPage.texts.includes("Check updates") && !updatesPage.updateReady, "development builds keep library sync separate from release updates");
    assert(updatesPage.texts.includes("Language") && updatesPage.texts.includes("Write mode"), "Settings keeps other sections on the same page");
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
    assert(aiPage.elements.some((element) => element.testId === "llm-mode-managed" && element.name === "Managed") && aiPage.elements.some((element) => element.testId === "llm-mode-byok" && element.name === "Direct MiniMax key"), "AI service exposes Managed and Direct MiniMax mode controls");
    assert(!aiText.includes("Models, provider keys and reasoning stay on the server"), "AI service does not claim language model calls stay on the server");
    assert(!aiPage.elements.some((element) => element.role === "button" && ["OpenAI", "Anthropic", "OpenRouter", "gpt-4o-mini"].includes(element.name)), "AI service offers no alternate LLM provider or model selection");
    assert(aiText.includes("No local API key is needed"), "Managed AI service requires no local API key");
    assert(!aiText.includes("No MiniMax API key is stored yet"), "Managed AI service does not use local key readiness");
    assert(!aiPage.elements.some((element) => element.role === "button" && element.name === "Save key"), "Managed AI service hides the local key form");
    assert(aiText.includes("Sign in below to use managed AI."), "Managed AI readiness follows the local gateway account session");
    assert(aiPage.elements.some((element) => element.role === "button" && element.name === "Sign in") && aiPage.elements.some((element) => element.role === "button" && element.name === "Sign out"), "Managed AI service exposes server account actions");
    await desktop.rpc("ui.click", { target: "testid:llm-mode-byok" });
    const directPage = await waitSnapshot((snap) => snap.settingsPage === "AI service" && snap.texts.includes("No MiniMax API key is stored yet"), "AI service switches to direct MiniMax key");
    const directText = directPage.texts.join("\n");
    assert(directText.includes("No MiniMax API key is stored yet") && directPage.elements.some((element) => element.role === "button" && element.name === "Save key"), "Direct AI service exposes MiniMax key availability and save");
    assert(!directText.includes("No local API key is needed"), "Direct AI service does not claim to be managed");
    await openSettings("TTS");
    const persistedDirect = await openSettings("AI service");
    assert(persistedDirect.texts.join("\n").includes("No MiniMax API key is stored yet") && persistedDirect.elements.some((element) => element.role === "button" && element.name === "Save key"), "Direct AI service selection persists after leaving settings");
    await desktop.rpc("ui.click", { target: "testid:llm-mode-managed" });
    const managedAgain = await waitSnapshot((snap) => snap.settingsPage === "AI service" && snap.texts.join("\n").includes("No local API key is needed"), "AI service switches back to Managed");
    const managedAgainText = managedAgain.texts.join("\n");
    assert(managedAgainText.includes("No local API key is needed") && !managedAgainText.includes("No MiniMax API key is stored yet"), "Managed AI service needs no local API key after switching back");
    assert(managedAgain.elements.some((element) => element.role === "button" && element.name === "Sign in") && managedAgain.elements.some((element) => element.role === "button" && element.name === "Sign out"), "Managed AI service restores server account actions after switching back");
    await openSettings("Library & Updates");
    const persistedManaged = await openSettings("AI service");
    assert(persistedManaged.texts.join("\n").includes("No local API key is needed") && !persistedManaged.elements.some((element) => element.role === "button" && element.name === "Save key"), "Managed AI service selection persists after leaving settings");
    await desktop.rpc("ui.click", { target: "Sign out" });
    const signOutConfirm = await waitSnapshot((snap) => snap.confirm && snap.confirm.title.includes("Sign out") ? snap : null, "Sign out confirmation");
    assert(signOutConfirm.toasts.filter((toast) => toast.title === "Signed out").length === 0, "Sign out waits for confirmation before sending the command");
    const blocked = await key("cmd+n");
    assert(blocked.confirm?.label === "Confirm sign out" && blocked.screen === "Settings", "a confirmation blocks navigation");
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

    const library = await clickWait("role:button:Library", (snap) => snap.screen === "Library", "top navigation Library by role selector");
    assert(library.texts.includes("Import"), "Library exposes the import action");
    const importOpen = await clickWait("key:library-import", s => dialog(s, "Import a goof"), "Library opens the import form");
    await guardDialog(importOpen, "Import a goof");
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
      await desktop.rpc("ui.click", { target: "key:import-submit" });
      return waitSnapshot(s => s.pendingImport?.goofId === "ui-imported-goof" && dialog(s, "Review import"), "import review opens");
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
    const declinedImport = await waitSnapshot(s => !s.pendingImport && dialog(s, "Import a goof") && button(s, "Import goof") &&
      s.toasts.some(toast => toast.title === "Import declined"), "declining returns to the package form");
    assert(!declinedImport.goofs.some((goof) => goof.id === "ui-imported-goof"), "declining an import adds no goof");
    await key("Escape");
    await waitSnapshot(s => !dialog(s, "Import a goof") && s.screen === "Library", "Escape dismisses the import form");
    await clickWait("key:library-import", s => dialog(s, "Import a goof"), "reopen import");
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
    const saved = await paletteGo("Go to Home", "Dashboard");
    assert(saved.texts.includes("Your goofs") && saved.texts.includes("2 goofs") && saved.texts.includes("UI Imported Goof"),
      "the dashboard counts the edited goof and imported goof separately from bundled examples");
    for (const page of ["Workbench", "Library", "Goof Studio", "Settings"]) {
      await paletteGo("Go to " + page, page);
    }

    const geometrySignature = (snap) => JSON.stringify({
      viewport: snap.viewport ? [snap.viewport.width, snap.viewport.height, snap.viewport.right].map((value) => Number(value.toFixed(3))) : null,
      elements: (snap.elements || [])
        .filter((element) => Array.isArray(element.rect) && element.rect[2] > 0 && element.rect[3] > 0)
        .map((element) => [element.path, ...element.rect.map((value) => Number(value.toFixed(3)))]),
    });
    const settledSnapshot = async (label, predicate = () => true) => {
      let previous = null;
      return waitFor(async () => {
        const current = await snapshot(120);
        if (!current.viewport || !predicate(current)) {
          previous = null;
          return null;
        }
        const signature = geometrySignature(current);
        const stable = previous === signature;
        previous = signature;
        return stable ? current : null;
      }, { timeout: 5000, interval: 100, label });
    };
    const settledViewport = async (label) => settledSnapshot(label, (current) => Boolean(current.viewport));

    const showAtWidth = async (page, width) => {
      const target = {
        Dashboard: width <= 930 ? "role:button:Goofs Factory home" : "role:button:Home",
        "Goof Studio": "key:return-live",
      }[page] ?? "role:button:" + page;
      await desktop.rpc("ui.click", { target });
      return settledSnapshot(page + " at " + width + "x700", s => {
        if (s.screen !== page || s.palette || s.viewport.width !== width) return false;
        if (page === "Dashboard") return s.elements.some(e => e.key === "dashboard-build");
        if (page === "Goof Studio") return s.workspace === "Live" && s.focus.instanceId === created.id && button(s, "Reset");
        return s.elements.some(e => e.role === "heading" && e.name === page);
      });
    };

    const viewportOverflowElements = (snap) =>
      (snap.elements || [])
        .filter((element) => Array.isArray(element.rect) && element.rect[2] > 0 && element.rect[3] > 0 && element.rect[0] + element.rect[2] > (snap.viewport?.width ?? 0) + 0.5)
        .sort((a, b) => (b.rect[0] + b.rect[2]) - (a.rect[0] + a.rect[2]))
        .slice(0, 8)
        .map((element) => ({
          path: element.path,
          key: element.key ?? null,
          role: element.role ?? null,
          testId: element.testId ?? null,
          rect: element.rect.map((value) => Number(value.toFixed(2))),
        }));
    const layoutFailures = [];
    const overflowFailures = [];
    for (const width of [480, 900, 1024]) {
      await desktop.rpc("ui.resize", { width, height: 700 });
      const narrow = await settledViewport("Rune UI layout settles at " + width);
      assert(narrow.viewport.width === width, "the headless window resizes to " + width);
      for (const name of ["Goofs Factory home", "Library", "Workbench", "Search goofs and commands", "Settings", "Live Meter", "Stop live goof"]) {
        const item = button(narrow, name);
        assert(item && item.visible[2] >= item.rect[2] - 0.5 && item.visible[3] >= item.rect[3] - 0.5,
          name + " is fully visible at " + width);
      }
      const runTop = button(narrow, "Live Meter").rect[1];
      const [, navTop, , navHeight] = button(narrow, "Library").rect;
      assert((runTop >= navTop + navHeight) === (width <= 730), "the live strip takes its own row only on compact screens at " + width);
      for (const page of ["Dashboard", "Workbench", "Library", "Goof Studio", "Settings"]) {
        let view;
        try {
          view = await showAtWidth(page, width);
        } catch (error) {
          const failed = await snapshot();
          layoutFailures.push(page + " at " + width + "x700 navigation " + (error.message ?? String(error)) + " screen " + JSON.stringify(failed.screen) + " affected " + JSON.stringify(viewportOverflowElements(failed)));
          continue;
        }
        if (view.screen !== page) {
          layoutFailures.push(page + " at " + width + "x700 screen " + JSON.stringify(view.screen) + " affected " + JSON.stringify(viewportOverflowElements(view)));
        }
        if (view.viewport.right > view.viewport.width + 0.5) {
          layoutFailures.push(page + " at " + width + "x700 viewport width " + view.viewport.width + " right " + view.viewport.right + " affected " + JSON.stringify(viewportOverflowElements(view)));
        }
        try {
          assertNoOverflow(view, page + " at " + width + "x700");
        } catch (error) {
          overflowFailures.push(error.message ?? String(error));
        }
      }
      await desktop.rpc("ui.key", { key: "cmd+p" });
      const narrowPalette = await settledSnapshot("narrow palette opens " + width, (current) => current.palette === true && current.viewport?.width === width);
      if (narrowPalette.viewport.right > narrowPalette.viewport.width + 0.5) {
        layoutFailures.push("command palette at " + width + "x700 viewport width " + narrowPalette.viewport.width + " right " + narrowPalette.viewport.right + " affected " + JSON.stringify(viewportOverflowElements(narrowPalette)));
      }
      try {
        assertNoOverflow(narrowPalette, "command palette at " + width + "x700");
      } catch (error) {
        overflowFailures.push(error.message ?? String(error));
      }
      await desktop.rpc("ui.key", { key: "Escape" });
      const settled = await settledViewport("Rune UI closes the narrow palette at " + width);
      assert(settled.palette === false, "Escape closes the narrow palette");
    }
    const failures = [...layoutFailures, ...overflowFailures];
    assert(failures.length === 0, "no Rune layout or overflow failures across responsive screens:\n" + failures.join("\n"));

    await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    const restored = await settledViewport("Rune UI restores the wide layout");
    assert(restored.viewport.right <= 1280.5 && button(restored, "Home") && button(restored, "Live Meter") &&
      restored.texts.includes("Search"), "resizing back restores wide navigation with labeled search");

    const stopFixture = join(repoRoot, "e2e", "fixtures", "obs-stream-stop");
    const stopWorkspace = join(desktop.profile, "workspace", "goofs", "obs-stream-stop");
    mkdirSync(stopWorkspace, { recursive: true });
    cpSync(stopFixture, stopWorkspace, { recursive: true });
    const stopValidation = await desktop.rpc("goofs.validate", { goofId: "obs-stream-stop" });
    assert(stopValidation.ok === true && stopValidation.status === "ready", "the OBS stream stop fixture validates");
    await desktop.rpc("obs.connect", {});
    await desktop.rpc("instances.create", { goofId: "obs-stream-stop", id: "ui-stop-sibling", name: "Other Stop" });
    await desktop.rpc("instances.create", { goofId: "obs-stream-stop", id: "ui-stream-stop", name: "UI Stream Stop" });
    await desktop.rpc("instances.start", { instanceId: "ui-stream-stop" });
    const stopRow = (snap) => snap.instances.find((row) => row.id === "ui-stream-stop");
    const waitActionRelease = (key) => waitFor(async () => {
      const current = await snapshot();
      return current.pending.includes(key) ? null : true;
    }, { timeout: 5000, interval: 50, label: "the " + key + " action lock" });
    const confirmAction = async (label) => {
      const prompt = await waitSnapshot((snap) => snap.confirm && snap.confirm.label === label ? snap : null, label + " confirmation");
      const dialog = prompt.elements.find((element) => element.role === "alertdialog");
      assert(dialog, label + " confirmation is a dialog");
      const action = prompt.elements.find((element) => element.role === "button" && element.name === label && element.path.startsWith(dialog.path + "/"));
      assert(action, label + " confirmation offers its confirm action");
      await desktop.rpc("ui.click", { target: "path:" + action.path });
    };

    const stopRuns = await waitSnapshot(s => stopRow(s)?.status === "running" && button(s, "Running goofs"), "stream stop joins the running goofs");
    await openRunning(desktop, stopRuns, "UI Stream Stop");
    const stopStudio = await waitSnapshot(s => s.screen === "Goof Studio" && s.workspace === "Live" && s.focus.instanceId === "ui-stream-stop" &&
      stopRow(s)?.canArmStreamStop && button(s, "Arm stream stop"), "the stream stop instance opens its Studio");
    assert(stopStudio.elements.some((element) => element.testId === "stream-stop-arm") && stopStudio.texts.includes("Stream stop is not armed"), "the Studio offers to arm stream stop for a granted goof");
    assertA11y(stopStudio, "Stream stop Studio");
    await desktop.rpc("instances.event", { instanceId: "ui-stream-stop", event: { type: "chat", user: "viewer", text: "obs-stop-secret" } });
    await desktop.rpc("ui.click", { target: "role:button:Event details" });
    const refused = await waitSnapshot(s => s.texts.some(t => t === "Last action: Stop OBS stream · Not armed" ||
      t === "Last action: Stop OBS stream · Read only") ? s : null, "Live explains a refused stream stop");
    assert(refused.texts.includes("Last input: Chat message") && !refused.texts.join(" ").includes("obs-stop-secret"),
      "Live gives feedback without revealing the trigger");
    await guardDialog(refused, "Event details");
    await clickWait("key:dialog-close", s => !dialog(s, "Event details"), "dismiss event details");

    await desktop.rpc("ui.click", { target: "testid:stream-stop-arm" });
    const armPrompt = await waitSnapshot((snap) => snap.confirm && snap.confirm.title === "Arm stream stop for this goof?" ? snap : null, "arm stream stop confirmation");
    assert(armPrompt.confirm.body.includes("can’t be undone"), "the arm confirmation explains the irreversible stop");
    const guardArm = await key("cmd+p");
    assert(!guardArm.palette && guardArm.confirm?.label === "Arm stream stop" && !stopRow(guardArm).streamStopArmed,
      "the palette shortcut cannot bypass an arm confirmation");
    await desktop.rpc("ui.click", { target: "Cancel" });
    const armCancelled = await waitSnapshot((snap) => snap.confirm === null ? snap : null, "arm stream stop confirmation cancelled");
    assert(stopRow(armCancelled)?.streamStopArmed === false && !armCancelled.toasts.some((toast) => toast.title === "Stream stop armed"), "cancelling the arm confirmation sends no arm command");

    await desktop.rpc("ui.click", { target: "testid:stream-stop-arm" });
    await waitSnapshot((snap) => snap.confirm ? snap : null, "arm stream stop confirmation reopened");
    await confirmAction("Arm stream stop");
    const stopArmed = await waitSnapshot((snap) => stopRow(snap)?.streamStopArmed === true ? snap : null, "stream stop armed");
    assert(stopArmed.instances.find(row => row.id === "ui-stop-sibling")?.streamStopArmed === false, "arming targets only the selected instance");
    assert(stopArmed.toasts.some((toast) => toast.title === "Stream stop armed"), "confirming the arm reports Stream stop armed");
    assert(stopArmed.texts.includes("Stream stop is armed for this goof") && stopArmed.elements.some((element) => element.testId === "stream-stop-disarm"), "the Studio shows the armed state and its disarm action");
    const dismissed = await key("Escape");
    assert(!dismissed.toasts.some(t => t.title === "Stream stop armed"), "dismiss the temporary armed notice before checking the persistent warning");
    for (const tab of ["Configure", "Rehearse"]) {
      if (tab === "Rehearse") await clickWait("key:cancel-setup",
        snap => snap.elements.some(e => e.testId === "stream-stop-disarm"), "Cancel returns to the armed instance");
      const other = await clickWait("role:button:" + tab,
        snap => snap.workspace === tab && !snap.elements.some(e => e.testId === "stream-stop-disarm"),
        "leave live controls for " + tab);
      assert(stopRow(other).streamStopArmed && other.texts.some(t => t.includes("Stream stop armed")),
        tab + " keeps the armed warning visible after the toast closes");
      const menu = await clickWait("key:return-live", s => dialog(s, "Running goofs"), "access Stop from " + tab);
      if (tab === "Configure") await guardDialog(menu, "Running goofs");
      const run = button(menu, "UI Stream Stop");
      assert(run && menu.elements.some(e => e.parent === run.parent && e.name === "Stop live goof" && !e.disabled),
        tab + " keeps Stop available for the armed goof");
      await key("Escape");
    }
    await waitSnapshot(snap => snap.rehearsal?.messages === 0 ? snap : null, "private copy starts while Live is armed", 20000);
    await desktop.rpc("ui.setInput", { key: "practice.message", value: "obs-stop-secret" });
    const simulated = await clickWait("role:button:Send test message",
      snap => snap.rehearsal?.changes.includes("Would stop the OBS stream"), "simulate a stop while the live copy is armed");
    assert(stopRow(simulated).streamStopArmed && stopRow(simulated).state.chats === 1, "simulation neither consumes the live arm nor sends live chat");
    await desktop.rpc("ui.click", { target: "role:button:Rehearsal options" });
    await clickWait("role:button:End rehearsal", snap => !snap.rehearsal, "end only the private copy");
    await clickWait("key:mode:Live", snap => snap.elements.some(e => e.testId === "stream-stop-disarm"), "return to the armed instance");

    const replayed = await clickWait("role:button:Replay privately: viewer · Chat message",
      snap => snap.rehearsal?.changes.includes("Would stop the OBS stream") && snap.rehearsal.feedback.includes("Private replay"),
      "replay simulates the refused stop even with Live armed");
    assert(stopRow(replayed).streamStopArmed && stopRow(replayed).state.chats === 1,
      "private replay preserves Live state and arming");
    assert(!replayed.texts.join(" ").includes("obs-stop-secret"), "private replay hides the trigger");
    await clickWait("key:mode:Live", snap => snap.elements.some(e => e.testId === "stream-stop-disarm"), "return from replay");
    await waitActionRelease("stream-stop:ui-stream-stop");
    await desktop.rpc("ui.click", { target: "testid:stream-stop-disarm" });
    const stopDisarmed = await waitSnapshot((snap) => stopRow(snap)?.streamStopArmed === false ? snap : null, "stream stop disarmed");
    assert(stopDisarmed.toasts.some((toast) => toast.title === "Stream stop disarmed"), "disarming reports Stream stop disarmed");
    assert(stopDisarmed.texts.includes("Stream stop is not armed") && stopDisarmed.elements.some((element) => element.testId === "stream-stop-arm"), "the Studio returns to the armable state");

    await waitActionRelease("stream-stop:ui-stream-stop");
    await desktop.rpc("ui.click", { target: "testid:stream-stop-arm" });
    await waitSnapshot((snap) => snap.confirm ? snap : null, "arm stream stop confirmation before the instance stop");
    await confirmAction("Arm stream stop");
    await waitSnapshot((snap) => stopRow(snap)?.streamStopArmed === true ? snap : null, "stream stop armed before the instance stop");
    await desktop.rpc("instances.stop", { instanceId: "ui-stream-stop" });
    const stopStopped = await waitSnapshot((snap) => stopRow(snap)?.status === "stopped" ? snap : null, "the stream stop instance stops");
    assert(stopRow(stopStopped).streamStopArmed === false && stopRow(stopStopped).canArmStreamStop === false, "stopping the instance clears the stream stop arm");
    assert(!stopStopped.elements.some((element) => element.testId === "stream-stop-status"), "the Studio hides the stream stop card for a stopped instance");
    await desktop.rpc("instances.start", { instanceId: "ui-stream-stop" });
    const stopRestarted = await waitSnapshot((snap) => stopRow(snap)?.status === "running" ? snap : null, "the stream stop instance restarts");
    assert(stopRow(stopRestarted).streamStopArmed === false && stopRow(stopRestarted).canArmStreamStop === true, "restarting the instance starts disarmed and armable");
    const restartedDetails = await clickWait("role:button:Event details", s => dialog(s, "Event details"), "inspect restarted run");
    assert(!restartedDetails.texts.some(t => t.startsWith("Last action:")) &&
      !button(restartedDetails, "Replay privately: viewer · Chat message"), "a restarted run begins with no previous action or replay");
    await key("Escape");
    assert(stopRestarted.texts.includes("Stream stop is not armed") && stopRestarted.elements.some((element) => element.testId === "stream-stop-arm"), "the Studio after restart shows the unarmed arm action");

    await desktop.rpc("ui.resize", { width: 900, height: 700 });
    const streamStudio900 = await settledSnapshot("the stream stop Studio at 900x700", (snap) => snap.screen === "Goof Studio" && snap.viewport?.width === 900 && stopRow(snap)?.status === "running");
    assert(streamStudio900.viewport.right <= 900.5, "the stream stop Studio fits the 900px viewport");
    assert(streamStudio900.elements.some((element) => element.testId === "stream-stop-status"), "the stream stop card is laid out at 900px");
    assertNoOverflow(streamStudio900, "the stream stop Studio at 900x700");
    await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    await settledViewport("Rune UI restores the wide layout after the stream stop check");

    await checkManualReview(desktop);

    await desktop.rpc("ui.key", { key: "cmd+n" });
    const shortcutNew = await waitSnapshot(s => s.screen === "Dashboard", "mod+n opens Home");
    assert(shortcutNew.elements.some(e => e.key === "dashboard.prompt"), "mod+n opens the Home composer");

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

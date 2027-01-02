import { cpSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, assertNoOverflow, waitFor } from "../lib/util.mjs";

export default async function run() {
  const d = await startDesktop();
  const goofId = "panel-composition";
  const dir = join(d.profile, "workspace", "goofs", goofId);
  const button = (s, name) => s.elements.find(e => e.role === "button" && e.name === name && !e.disabled);
  const screen = (label, predicate) => waitFor(async () => {
    const s = await d.rpc("ui.snapshot", { waitMs: 120 });
    return predicate(s) ? s : null;
  }, { label, timeout: 15000, interval: 100 });
  const click = async name => {
    const s = await screen(name, s => button(s, name));
    await d.rpc("ui.click", { target: "path:" + button(s, name).path });
  };
  const shortcutsByAction = snapshot => Object.fromEntries(
    (snapshot.panelShortcuts ?? []).map(item => [item.action, item]),
  );
  const reloadPanel = async () => {
    await d.rpc("panel.compile", { goofId });
    await d.rpc("ui.key", { key: "cmd+k" });
    await screen("palette open to reload panels", s => s.palette);
    await d.rpc("ui.setInput", { key: "palette", value: "Reload the panels" });
    await screen("palette filters to reload", s => s.paletteQuery === "Reload the panels" && s.paletteLabel === "Reload the panels");
    await d.rpc("ui.key", { key: "Enter" });
  };
  try {
    cpSync(join(repoRoot, "e2e", "fixtures", goofId), dir, { recursive: true });
    const validation = await d.rpc("goofs.validate", { goofId });
    assert(validation.ok, "fixture validation: " + JSON.stringify(validation.report?.diagnostics ?? validation.status).slice(0, 900));
    const panel = await d.rpc("panel.compile", { goofId });
    const nodes = panel.manifest.tree.nodes;
    assert(nodes.every(n => n.kind.startsWith("ui.")), "only primitives reach the host");
    assert(
      nodes.some(n => n.kind === "ui.button" && n.props.image === "sun" && n.props.variant === "tile"),
      "a bundled image alias backs a tile action",
    );
    assertEqual(nodes.filter(n => n.kind === "ui.toggle").length, 2, "both bingo cells expanded");
    assertEqual(nodes.filter(n => n.kind === "ui.button" && n.props.action?.$action === "action.pick").length, 1, "one reusable row template");
    await d.rpc("instances.create", { goofId, id: "composition", name: "Composition run" });
    await d.rpc("instances.start", { instanceId: "composition" });
    await d.rpc("settings.set", { key: "ui.shortcut.settings", value: "mod+3" });
    const state = async () => (await d.rpc("instances.get", { instanceId: "composition" })).state;

    // Open the window after the replacement so there is no previous Library row to fall back to.
    const manifestPath = join(dir, "goof.json");
    const original = readFileSync(manifestPath, "utf8");
    writeFileSync(manifestPath, JSON.stringify({
      ...JSON.parse(original), goofApi: 999, name: "Unavailable replacement",
      permissions: [{ action: "obs.stream.stop", resource: "obs/stream", effect: "allow" }],
    }));
    assertEqual((await d.rpc("goofs.readiness", { instanceId: "composition" })).status, "blocked", "next start is blocked");
    await d.rpc("ui.start");
    await d.rpc("ui.resize", { width: 900, height: 700 });
    await screen("run without a Library entry", s => !s.goofs.some(g => g.id === goofId) && button(s, "Composition run"));
    await d.rpc("ui.click", { target: "key:return-live" });
    const pinned = await screen("selected checked run", s => s.workspace === "Live" && s.focus.instanceId === "composition" &&
      shortcutsByAction(s)["action.pad_2"]?.target === "live:composition");
    assert(button(pinned, "Pad 2") && button(pinned, "Stop live goof") && button(pinned, "Live options"),
      "the title bar opens visible Live controls for the active shortcut even without the Library entry");
    assert(!button(pinned, "Configure") && !button(pinned, "Rehearse") && !button(pinned, "Arm stream stop"),
      "the unavailable replacement cannot be edited, rehearsed or armed");
    const shortcut = shortcutsByAction(pinned)["action.pad_2"];
    await click("Live options");
    const options = await screen("Live-only menu", s => button(s, "Permissions"));
    assert(!button(options, "Rename goof") && !button(options, "Ask for a change"), "Live options omit editing");
    await click("Permissions");
    const permissions = await screen("checked permissions", s => s.texts.includes("controls.update * (allow)"));
    assert(!permissions.texts.some(t => t.includes("obs.stream.stop")), "the replacement supplies no grants");
    await d.rpc("ui.key", { key: "Escape" });
    await screen("return to the checked panel", s => !s.elements.some(e => e.role === "dialog") && button(s, "Pad 2"));
    await d.rpc("ui.key", { key: shortcut.spec });
    const played = await screen("checked shortcut reaches the run", s =>
      s.instances.find(i => i.id === "composition")?.state.clip === "pad_2" && !s.pending.some(k => k.includes("action.pad_2")));
    assert(!played.elements.some(e => e.name?.startsWith("Replay privately:")), "there is no replacement to rehearse");
    await click("Stop live goof");
    const stopped = await screen("unavailable goof stopped", s => s.instances.find(i => i.id === "composition")?.status === "stopped");
    assert(!stopped.panelShortcuts.length && !button(stopped, "Pad 2") && !button(stopped, "Live options") &&
      !button(stopped, "Start fresh") && !stopped.elements.some(e => e.key === "start-goof") && !stopped.goofs.some(g => g.id === goofId),
      "Stop removes the Live-only controls without creating a Library entry or offering a restart");
    const inactive = await d.rpc("ui.key", { key: shortcut.spec });
    assert(!inactive.pending.some(k => k.includes("action.pad_2")), "the stopped panel cannot dispatch hidden actions");
    assertEqual((await state()).clip, "pad_2", "Stop preserves the checked run's last action");
    writeFileSync(manifestPath, original);
    await d.rpc("instances.start", { instanceId: "composition" });
    const parked = join(d.profile, "parked-composition");
    const db = new DatabaseSync(join(d.profile, "goofs.db"));
    renameSync(dir, parked);
    try {
      db.exec(`CREATE TRIGGER reject_pause BEFORE UPDATE OF status ON instances
        WHEN OLD.id='composition' AND OLD.status='running' AND NEW.status!='running'
        BEGIN SELECT RAISE(ABORT, 'fixture rejected pause'); END`);
      const savedStatus = () => db.prepare("SELECT status FROM instances WHERE id='composition'").get().status;
      await d.rpc("ui.start");
      await screen("running without installed files", s => !s.goofs.some(g => g.id === goofId) && button(s, "Composition run"));
      await d.rpc("ui.click", { target: "key:return-live" });
      await screen("select the missing installation", s => s.focus.instanceId === "composition" && button(s, "Pad 2"));
      await click("Stop live goof");
      const paused = await screen("runner stopped without saving", s => s.instances.find(i => i.id === "composition")?.status === "stopped");
      const warning = "Goof stopped, but the status couldn’t be saved";
      const recoveryOnly = s => s.focus.instanceId === "composition" && button(s, "Retry saving Stop") &&
        s.texts.some(t => t.includes("Goofs Factory may retry on restart.")) && !s.goofs.some(g => g.id === goofId) &&
        !s.panelShortcuts.length && !s.elements.some(e => e.key === "return-live" || e.key === "start-goof" ||
          ["Pad 2", "Live options", "Stop live goof", "Start fresh", "Configure", "Rehearse", "Permissions", "Review", "Open overlay in browser", "Place overlay"].includes(e.name));
      assert(recoveryOnly(paused) && savedStatus() === "running", "missing files leave only the selected run’s Stop recovery");
      assertEqual(paused.toast?.title, warning, "Stop distinguishes a failed save from a running goof");
      await d.rpc("ui.key", { key: "Escape" });
      await click("Retry saving Stop");
      const failed = await screen("retry still cannot save", s => s.toast && button(s, "Retry saving Stop"));
      assertEqual(failed.toast.title, warning, "retry reports the save failure, not a failed shutdown");
      assert(recoveryOnly(failed) && savedStatus() === "running", "rejected retry keeps the recovery action");
      await d.rpc("ui.key", { key: "Escape" });
      await click("Home");
      await d.rpc("ui.key", { key: "cmd+k" });
      await d.rpc("ui.setInput", { key: "palette", value: "Open Composition run" });
      await screen("open the stopped instance for recovery", s => s.paletteLabel === "Open Composition run");
      await d.rpc("ui.key", { key: "Enter" });
      await screen("reopen only the selected recovery", s => !s.palette && recoveryOnly(s));
      db.exec("DROP TRIGGER reject_pause");
      await click("Retry saving Stop");
      const cleared = await screen("saved Stop returns to missing-goof view", s => s.texts.includes("Open a goof from Home or Library"));
      assert(!button(cleared, "Retry saving Stop") && !cleared.goofs.some(g => g.id === goofId) && savedStatus() === "stopped",
        "saving Stop clears recovery without reinstating the goof");
      assertEqual((await state()).clip, "pad_2", "retry preserves the selected run’s progress");
    } finally {
      db.exec("DROP TRIGGER IF EXISTS reject_pause");
      db.close();
      renameSync(parked, dir);
    }
    await d.rpc("instances.start", { instanceId: "composition" });
    await d.rpc("ui.start");
    await d.rpc("ui.resize", { width: 900, height: 700 });
    await screen("running goof in title bar", s => s.elements.some(e => e.key === "return-live" && e.name === "Composition run"));
    await d.rpc("ui.click", { target: "key:return-live" });
    const initial = await screen("bounded list", s => button(s, "Grace") && s.texts.includes("Lin"));
    assert(!button(initial, "Lin") && !button(initial, "Clear") && !initial.texts.includes("Offscreen"), "disabled, conditional and clipped rows");
    assert(initial.elements.some(e => e.role === "button" && e.name === "Lin" && e.disabled), "locked rows expose a disabled control");
    assertNoOverflow(initial, "composed controls");
    const liveShortcuts = shortcutsByAction(initial);
    for (const action of ["action.pad_1", "action.pad_2"]) {
      assert(liveShortcuts[action], "eligible panel button exposes a shortcut: " + action);
    }
    assert(!liveShortcuts["action.reverse"], "configured app chord wins over a panel shortcut");
    assert(!liveShortcuts["action.clear"], "destructive actions stay click-only");
    assert(!liveShortcuts["action.pick"], "repeated row templates do not claim shortcuts");
    assertEqual(
      new Set(Object.values(liveShortcuts).map(item => item.spec)).size,
      Object.keys(liveShortcuts).length,
      "eligible panel buttons get unique shortcuts",
    );
    const pad1Shortcut = liveShortcuts["action.pad_1"];
    assert(initial.texts.includes(pad1Shortcut.label), "the shortcut hint renders on the panel button");
    assert(
      initial.elements.some(e => e.role === "button" && e.name === "Pad 1" && e.description === "Shortcut " + pad1Shortcut.label),
      "the panel button describes its shortcut",
    );
    await d.rpc("ui.key", { key: pad1Shortcut.spec });
    await screen("shortcut sends pad 1", s => s.texts.includes("pad_1"));
    assertEqual((await state()).clip, "pad_1", "a stable shortcut dispatches the panel action");
    await click("Chat pick");
    await click("Pad 2");
    await screen("second pad action", s => s.texts.includes("pad_2"));
    const marked = await state();
    assert(marked.bingo_chat && !marked.bingo_free, "Live logic reads the updated toggle on the next action");
    await click("Ada");
    await screen("first live pick", s => s.texts.includes("a1") && button(s, "Clear"));
    await click("Grace");
    await screen("conditional Clear", s => button(s, "Clear") && s.texts.includes("b2"));
    await click("Clear");
    await screen("hide Clear", s => !button(s, "Clear"));
    await click("Reverse");
    await screen("changed order", s => button(s, "Offscreen") && !button(s, "Ada"));
    await click("Grace");
    await screen("same ID after reorder", s => s.texts.includes("b2"));
    assertEqual((await state()).winner, "b2", "action carries the stable row ID");
    const liveBeforeSuspend = await state();
    await d.rpc("ui.key", { key: "Escape" });
    await d.rpc("ui.key", { key: "cmd+k" });
    await screen("palette open", s => s.palette);
    const paletteAfterShortcut = await d.rpc("ui.key", { key: pad1Shortcut.spec });
    assert(paletteAfterShortcut.palette && paletteAfterShortcut.paletteQuery === "", "panel shortcuts stay suspended in the palette");
    assertEqual((await state()).clip, liveBeforeSuspend.clip, "a shortcut in the palette does not dispatch");
    await d.rpc("ui.key", { key: "Escape" });
    await screen("palette closed", s => !s.palette);
    await click("Configure");
    await screen("ready hides panel", s => !button(s, "Pad 1") && (s.panelShortcuts ?? []).length === 0);
    await d.rpc("ui.key", { key: pad1Shortcut.spec });
    assertEqual((await state()).clip, liveBeforeSuspend.clip, "navigation off the live panel suspends shortcuts");
    await click("Cancel");
    await screen("live panel restored", s => button(s, "Pad 1"));
    await click("Rehearse");
    const rehearsal = await screen("fresh private list", s => button(s, "Ada") && !button(s, "Clear"));
    const rehearsalShortcuts = shortcutsByAction(rehearsal);
    for (const [action, liveShortcut] of Object.entries(liveShortcuts)) {
      assertEqual(rehearsalShortcuts[action]?.spec, liveShortcut.spec, "shortcut stays stable across Live and Rehearse: " + action);
    }
    await d.rpc("ui.key", { key: rehearsalShortcuts["action.pad_1"].spec });
    await screen("rehearsal shortcut sends pad 1", s => s.texts.includes("pad_1"));
    assertEqual((await state()).clip, liveBeforeSuspend.clip, "rehearsal shortcut leaves live state alone");
    await d.rpc("ui.click", { target: "key:practice.message" });
    await screen("message field focused", s => s.focusedKey === "practice.message");
    const typing = await d.rpc("ui.key", { key: rehearsalShortcuts["action.pad_2"].spec });
    assert(!typing.pending.some(key => key.includes("action.pad_2")), "typing suspends action shortcuts");
    await click("Ada");
    await screen("private selection", s => s.texts.includes("a1") && button(s, "Clear") && s.texts.includes("pad_1"));
    assertEqual((await state()).winner, "b2", "private row click leaves live selection alone");
    await click("Clear");
    await screen("rehearsal Clear", s => !button(s, "Clear") && !s.texts.includes("a1"));
    assertEqual((await state()).winner, "b2", "rehearsal Clear leaves live selection alone");
    await click("Chat pick");
    await click("Pad 2");
    await screen("Rehearsal follows the same toggle", s => s.rehearsal?.controls.mark_b === true && s.texts.includes("pad_2"));
    await d.rpc("ui.click", { target: "role:textbox:Player ID" });
    await d.rpc("ui.key", { key: "text:d4" });
    await click("Set");
    await screen("typed pick outside the visible list", s => s.rehearsal?.controls.pick === "d4" && button(s, "Clear"));
    assertEqual((await state()).winner, "b2", "typing in rehearsal leaves Live untouched");
    await click("Rehearsal options");
    await click("End rehearsal");
    await screen("private panel ended", s => !s.rehearsal);
    await click("Live");
    const restored = await screen("live panel after rehearsal", s => button(s, "Pad 1") && s.texts.includes("b2"));
    const actions = restored.elements.filter(e => e.role === "button" && e.name?.startsWith("Replay privately: You · "));
    assertEqual(actions.map(e => e.name.split(" · ").at(-1)), [
      "Pad 1", "Chat pick = On", "Pad 2", "Pick", "Pick", "Clear", "Reverse", "Pick",
    ], "one replay per live action, in order, without private actions or raw player IDs");
    // All three picks have the same public label. The oldest still points to Ada after Reverse.
    const oldestPick = actions.find(e => e.name === "Replay privately: You · Pick");
    await d.rpc("ui.click", { target: "path:" + oldestPick.path });
    const replay = await screen("replay first row privately", s => s.rehearsal?.feedback === "Private replay · You · Pick" &&
      s.texts.includes("Replay · Pick") && s.texts.includes("a1") && button(s, "Clear"));
    assertEqual(replay.rehearsal.controls.pick, "a1", "replay carries the original control value");
    assertEqual(replay.rehearsal.messages, 0, "manual replay is not a chat message");
    assertEqual(replay.rehearsal.clock, 0, "manual replay leaves the private clock alone");
    assertEqual(await state(), liveBeforeSuspend, "replay preserves the live winner, order and pad");
    await click("Rehearsal options");
    await click("End rehearsal");
    await screen("replay ended", s => !s.rehearsal);
    await click("Live");
    await screen("live panel after replay", s => button(s, "Pad 1") && s.texts.includes("b2"));

    writeFileSync(join(dir, "panel.tsx"), `import { ui } from "@goofs/goof-sdk";
export default function Panel() {
  return <ui.screen title="Panel Composition">
    <ui.row>
      <ui.button label="Compact pad" action="action.pad_1" variant="compact" image="sun" />
      <ui.button label="Tile pad" action="action.pad_2" variant="tile" image="moon" />
      <ui.button label="Clear" action="action.clear" variant="destructive" />
    </ui.row>
    <ui.text bind="state.clip" />
    <ui.column visible={false}>
      <ui.button label="Hidden reverse" action="action.reverse" />
      <ui.button label="Hidden toggle" action="action.mark_a" />
    </ui.column>
  </ui.screen>;
}`);
    await reloadPanel();
    const compactPanel = await screen("compact and tile panel", s => button(s, "Compact pad") && button(s, "Tile pad") && s.panelShortcuts?.length === 3);
    const compactButton = button(compactPanel, "Compact pad");
    const tileButton = button(compactPanel, "Tile pad");
    assert(compactButton.rect[3] < tileButton.rect[3], "compact and tile variants select distinct panel templates");
    assertNoOverflow(compactPanel, "image-backed tiles");
    const hidden = compactPanel.panelShortcuts.find(item => item.action === "action.mark_a");
    assert(hidden && !button(compactPanel, "Hidden toggle"), "hidden ancestors reserve but hide shortcuts");
    const ignored = await d.rpc("ui.key", { key: hidden.spec });
    assert(!ignored.pending.some(key => key.includes("action.mark_a")), "a hidden branch cannot dispatch");
    const compactShortcut = compactPanel.panelShortcuts.find(item => item.action === "action.pad_1");
    const pressed = await d.rpc("ui.key", { key: compactShortcut.spec });
    assert(pressed.pending.some(key => key.includes("action.pad_1")), "panel action exposes pending feedback");
    assert(pressed.elements.some(e => e.role === "button" && e.name === "Compact pad" && e.busy), "pending panel buttons show busy status");
    await screen("compact shortcut sends pad 1", s => s.texts.includes("pad_1"));
    assertEqual((await state()).clip, "pad_1", "compact panel shortcut still dispatches to live");
    assert(!(await state()).bingo_free, "hidden toggle never fired");

    writeFileSync(join(dir, "panel.tsx"), `import { ui } from "@goofs/goof-sdk";
export default function Panel() {
  return <ui.screen><ui.row>
    <ui.button label="Sun pad" action="action.pad_1" image="sun" />
    <ui.button label="Reverse" action="action.reverse" visible={false} />
  </ui.row></ui.screen>;
}`);
    await reloadPanel();
    for (const workspace of ["Live", "Rehearse"]) {
      if (workspace === "Rehearse") await click("Rehearse");
      const row = await screen(workspace + " image action", s => s.workspace === workspace && button(s, "Sun pad") &&
        s.elements.some(e => e.parent === button(s, "Sun pad").index && e.testId === "panel-button-image"));
      assert(!button(row, "Pad 1") && !button(row, "Pad 2") && !button(row, "Reverse"),
        workspace + " respects a workspace panel's renamed, omitted and hidden controls");
    }
    await click("Rehearsal options");
    await click("End rehearsal");
    await screen("image rehearsal ended", s => !s.rehearsal);
    await click("Live");
    await screen("live image panel restored", s => button(s, "Sun pad"));

    // The replacement reuses an action ID that would erase the old run's winner.
    const logicPath = join(dir, "logic.ts");
    const logic = readFileSync(logicPath, "utf8");
    const replacement = logic.replace('state.winner = ""; state.picked = false;', 'state.clip = "chime";');
    assert(replacement !== logic, "the replacement changes what Clear does");
    writeFileSync(logicPath, replacement);
    writeFileSync(join(dir, "panel.tsx"), `import { ui } from "@goofs/goof-sdk";
export default function Panel() {
  return <ui.screen><ui.button label="Play chime" action="action.clear" /></ui.screen>;
}`);
    const changed = await d.rpc("goofs.validate", { goofId });
    assert(changed.ok, "the replacement is a valid goof in its own right");
    await reloadPanel();
    const replaced = await screen("Live after workspace replacement", s =>
      !s.palette && s.workspace === "Live" && s.focus.instanceId === "composition" &&
      (button(s, "Play chime") || button(s, "Clear")));
    assert(!button(replaced, "Play chime") && !shortcutsByAction(replaced)["action.clear"],
      "the replacement's Play chime button and shortcut must not clear the running winner");
    assertEqual((await state()).winner, "b2", "the original run still has its winner");
    await click("Replay privately: You · Clear");
    const refused = await screen("replay checks the goof behind the action", s =>
      !s.pending.includes("replay-input") && (s.rehearsal || s.toasts.some(t => t.title === "Replay unavailable")));
    assert(refused.workspace === "Live" && !refused.rehearsal &&
      refused.toasts.some(t => t.title === "Replay unavailable" && t.detail.includes("different version")),
      "an old Clear cannot replay as Play chime in the replacement");
    assertEqual((await state()).winner, "b2", "refused replay leaves the running winner alone");
    await d.rpc("ui.key", { key: "Escape" });
    await click("Clear");
    await screen("original Clear still works", s => s.instances.find(i => i.id === "composition")?.state.winner === "");
    assertEqual((await state()).clip, "pad_1", "the old run clears the winner without playing a chime");
    await d.rpc("instances.stop", { instanceId: "composition" });
    const installed = readFileSync(join(dir, "panel.json"), "utf8");
    cpSync(join(repoRoot, "e2e", "fixtures", "personal-media", "red.jpg"), join(dir, "assets", "sun.jpg"));
    cpSync(join(dir, "assets", "sun.png"), join(dir, "assets", "other", "moon.png"));
    for (const [label, body] of [
      ["ambiguous stem", 'export default function Panel() { return <ui.screen><ui.button label="Bad" action="action.pad_1" image="sun" /></ui.screen>; }'],
      ["ambiguous filename", 'export default function Panel() { return <ui.screen><ui.button label="Bad" action="action.pad_1" image="moon.png" /></ui.screen>; }'],
      ["recursive", "function Loop() { return <Loop />; } export default function Panel() { return <Loop />; }"],
      ["dynamic prop", "function Cell({name}) { return <ui.text value={name} />; } export default function Panel() { return <Cell name={read()} />; }"],
      ["indirect recursion", "function A() { return <B />; } function B() { return <A />; } export default function Panel() { return <A />; }"],
      ["duplicate ID", 'function Cell() { return <ui.text id="cell" />; } export default function Panel() { return <ui.row><Cell /><Cell /></ui.row>; }'],
      ["dynamic action", 'export default function Panel() { return <ui.button label="Bad" action={{ $bind: "state.id" }} />; }'],
      ["nested repeat", 'export default function Panel() { return <ui.list repeat="state.players" maxItems={2}><ui.list repeat="state.players" maxItems={2}><ui.text /></ui.list></ui.list>; }'],
      ["fragment budget", 'export default function Panel() { return <ui.row><>' + "<ui.text />".repeat(65) + '</></ui.row>; }'],
      ["out of scope", 'export default function Panel() { return <ui.text bind="item.name" />; }'],
      ["expanded budget", 'export default function Panel() { return <ui.list repeat="state.players" maxItems={64}><ui.row><ui.text /><ui.text /><ui.text /></ui.row></ui.list>; }'],
      ["image URL", 'export default function Panel() { return <ui.screen><ui.button label="Bad" action="action.pad_1" image="https://example.com/sun.png" /></ui.screen>; }'],
      ["image path", 'export default function Panel() { return <ui.screen><ui.button label="Bad" action="action.pad_1" image="assets/sun.png" /></ui.screen>; }'],
      ["image traversal", 'export default function Panel() { return <ui.screen><ui.button label="Bad" action="action.pad_1" image="../sun.png" /></ui.screen>; }'],
      ["missing image", 'export default function Panel() { return <ui.screen><ui.button label="Bad" action="action.pad_1" image="missing" /></ui.screen>; }'],
      ["bound image", 'export default function Panel() { return <ui.screen><ui.button label="Bad" action="action.pad_1" image={{ $bind: "state.clip" }} /></ui.screen>; }'],
    ]) {
      writeFileSync(join(dir, "panel.tsx"), 'import { ui } from "@goofs/goof-sdk";\n' + body);
      const rejected = await d.rpc("panel.compile", { goofId }).then(() => null, error => error);
      assertEqual(rejected?.code, "panel_compile_failed", label + " panel rejected during lowering");
      assertEqual(readFileSync(join(dir, "panel.json"), "utf8"), installed, "preserve accepted panel after " + label);
    }
    writeFileSync(join(dir, "panel.tsx"), `import { ui } from "@goofs/goof-sdk";
export default function Panel() {
  return <ui.screen><ui.button label="Sun" action="action.pad_1" image="sun.png" /></ui.screen>;
}`);
    await d.rpc("panel.compile", { goofId });
    assert(readFileSync(join(dir, "panel.json"), "utf8").includes("sun.png"), "unique filename resolves a shared stem");

    const rps = "rps-battle-royale";
    await d.rpc("instances.create", { goofId: rps, id: "panel-rps", name: "Panel RPS" });
    await d.rpc("instances.start", { instanceId: "panel-rps" });
    await click("Panel RPS");
    const live = await screen("bundled RPS panel", s => button(s, "Start") && button(s, "Accept joins: on"));
    assert(!button(live, "Start round"), "the authored Start button replaces its generic control");
    const invites = async () => {
      await click("Live options");
      const menu = await screen("RPS viewer instructions", s => s.elements.some(e => e.key === "studio-options-list"));
      await d.rpc("ui.key", { key: "Escape" });
      await screen("RPS options close", s => !s.elements.some(e => e.key === "studio-options-list"));
      return button(menu, "Copy viewer instructions")?.description?.includes("!join");
    };
    assert(await invites(), "open joins have a shareable command");
    await click("Accept joins: on");
    await screen("close Live joins", s => s.instances.find(i => i.id === "panel-rps")?.state.joining === false);
    assert(!await invites(), "closed joins have no invitation to copy");
    await click("Rehearse");
    await screen("RPS rehearsal keeps its own toggle", s => s.rehearsal?.goofId === rps && button(s, "Accept joins: on"));
    await click("Accept joins: on");
    await screen("close private joins", s => s.rehearsal?.controls.joining === false && button(s, "Accept joins: off"));
    await click("Accept joins: off");
    await screen("reopen private joins", s => s.rehearsal?.controls.joining === true);
    assertEqual((await d.rpc("instances.get", { instanceId: "panel-rps" })).state.joining, false, "private joins leave Live closed");
  } finally {
    await d.close();
  }
}

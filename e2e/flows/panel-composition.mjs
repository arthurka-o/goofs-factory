import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
    assertEqual(nodes.filter(n => n.props.action?.$action === "action.pick").length, 1, "one reusable row template");
    await d.rpc("instances.create", { goofId, id: "composition", name: "Composition run" });
    await d.rpc("instances.start", { instanceId: "composition" });
    await d.rpc("settings.set", { key: "ui.shortcut.settings", value: "mod+3" });
    await d.rpc("ui.start");
    await d.rpc("ui.resize", { width: 900, height: 700 });
    await click("Composition run");
    const initial = await screen("bounded list", s => button(s, "Grace") && s.texts.includes("Lin"));
    assert(!button(initial, "Lin") && !button(initial, "Clear") && !initial.texts.includes("Offscreen"), "disabled, conditional and clipped rows");
    assert(initial.elements.some(e => e.role === "button" && e.name === "Lin" && e.disabled), "locked rows expose a disabled control");
    assertNoOverflow(initial, "composed controls");
    const state = async () => (await d.rpc("instances.get", { instanceId: "composition" })).state;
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
    assert(marked.bingo_chat && !marked.bingo_free, "independent toggle targets");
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
    await click("More options");
    await click("End rehearsal");
    await click("Live");
    await screen("live panel after rehearsal", s => button(s, "Pad 1"));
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
    await d.rpc("panel.compile", { goofId });
    await d.rpc("ui.key", { key: "cmd+k" });
    await screen("palette open to reload panels", s => s.palette);
    await d.rpc("ui.setInput", { key: "palette", value: "Reload the panels" });
    await screen("palette filters to reload", s => s.paletteQuery === "Reload the panels" && s.paletteLabel === "Reload the panels");
    await d.rpc("ui.key", { key: "Enter" });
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
    await d.rpc("instances.stop", { instanceId: "composition" });
    const installed = readFileSync(join(dir, "panel.json"), "utf8");
    cpSync(join(repoRoot, "e2e", "fixtures", "personal-media", "red.jpg"), join(dir, "assets", "sun.jpg"));
    cpSync(join(dir, "assets", "sun.png"), join(dir, "assets", "other", "moon.png"));
    for (const [label, body] of [
      ["unknown prop", 'export default function Panel() { return <ui.screen><ui.stat label="Score" bogus="bad" /></ui.screen>; }'],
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
      if (label === "unknown prop") {
        assert(rejected.message.includes("panel_unknown_prop") && rejected.message.includes("bogus")
          && rejected.message.includes("expected:") && !rejected.message.includes(dir), "panel error names the invalid prop and allowed alternatives");
      }
      assertEqual(readFileSync(join(dir, "panel.json"), "utf8"), installed, "preserve accepted panel after " + label);
    }
    writeFileSync(join(dir, "panel.tsx"), `import { ui } from "@goofs/goof-sdk";
export default function Panel() {
  return <ui.screen><ui.button label="Sun" action="action.pad_1" image="sun.png" /></ui.screen>;
}`);
    await d.rpc("panel.compile", { goofId });
    assert(readFileSync(join(dir, "panel.json"), "utf8").includes("sun.png"), "unique filename resolves a shared stem");
  } finally {
    await d.close();
  }
}

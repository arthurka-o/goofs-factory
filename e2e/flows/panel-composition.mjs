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
  try {
    cpSync(join(repoRoot, "e2e", "fixtures", goofId), dir, { recursive: true });
    const validation = await d.rpc("goofs.validate", { goofId });
    assert(validation.ok, "fixture validation: " + JSON.stringify(validation.report?.diagnostics ?? validation.status).slice(0, 900));
    const panel = await d.rpc("panel.compile", { goofId });
    const nodes = panel.manifest.tree.nodes;
    assert(nodes.every(n => n.kind.startsWith("ui.")), "only primitives reach the host");
    assertEqual(nodes.filter(n => n.kind === "ui.toggle").length, 2, "both bingo cells expanded");
    assertEqual(nodes.filter(n => n.props.action?.$action === "action.pick").length, 1, "one reusable row template");
    await d.rpc("instances.create", { goofId, id: "composition", name: "Composition run" });
    await d.rpc("instances.start", { instanceId: "composition" });
    await d.rpc("ui.start");
    await d.rpc("ui.resize", { width: 900, height: 700 });
    await click("Composition run");
    const initial = await screen("bounded list", s => button(s, "Grace") && s.texts.includes("Lin"));
    assert(!button(initial, "Lin") && !button(initial, "Clear") && !initial.texts.includes("Offscreen"), "disabled, conditional and clipped rows");
    assert(initial.elements.some(e => e.role === "button" && e.name === "Lin" && e.disabled), "locked rows expose a disabled control");
    assertNoOverflow(initial, "composed controls");
    const state = async () => (await d.rpc("instances.get", { instanceId: "composition" })).state;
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
    await click("Rehearse");
    await click("Begin rehearsal");
    await screen("fresh private list", s => button(s, "Ada") && !button(s, "Clear"));
    await click("Ada");
    await screen("private selection", s => s.texts.includes("a1") && button(s, "Clear"));
    assertEqual((await state()).winner, "b2", "private row click leaves live selection alone");
    await click("End rehearsal");
    await d.rpc("instances.stop", { instanceId: "composition" });
    const installed = readFileSync(join(dir, "panel.json"), "utf8");
    for (const [label, body] of [
      ["recursive", "function Loop() { return <Loop />; } export default function Panel() { return <Loop />; }"],
      ["dynamic prop", "function Cell({name}) { return <ui.text value={name} />; } export default function Panel() { return <Cell name={read()} />; }"],
      ["indirect recursion", "function A() { return <B />; } function B() { return <A />; } export default function Panel() { return <A />; }"],
      ["duplicate ID", 'function Cell() { return <ui.text id="cell" />; } export default function Panel() { return <ui.row><Cell /><Cell /></ui.row>; }'],
      ["dynamic action", 'export default function Panel() { return <ui.button label="Bad" action={{ $bind: "state.id" }} />; }'],
      ["nested repeat", 'export default function Panel() { return <ui.list repeat="state.players" maxItems={2}><ui.list repeat="state.players" maxItems={2}><ui.text /></ui.list></ui.list>; }'],
      ["fragment budget", 'export default function Panel() { return <ui.row><>' + "<ui.text />".repeat(65) + '</></ui.row>; }'],
      ["out of scope", 'export default function Panel() { return <ui.text bind="item.name" />; }'],
      ["expanded budget", 'export default function Panel() { return <ui.list repeat="state.players" maxItems={64}><ui.row><ui.text /><ui.text /><ui.text /></ui.row></ui.list>; }'],
    ]) {
      writeFileSync(join(dir, "panel.tsx"), 'import { ui } from "@goofs/goof-sdk";\n' + body);
      const rejected = await d.rpc("panel.compile", { goofId }).then(() => null, error => error);
      assertEqual(rejected?.code, "panel_compile_failed", label + " panel rejected during lowering");
      assertEqual(readFileSync(join(dir, "panel.json"), "utf8"), installed, "preserve accepted panel after " + label);
    }
  } finally {
    await d.close();
  }
}

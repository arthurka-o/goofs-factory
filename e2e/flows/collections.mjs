import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WsClient } from "../lib/ws.mjs";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, assertFieldCentered, assertNoOverflow, expectRpcError, waitFor } from "../lib/util.mjs";

export default async function run() {
  const d = await startDesktop();
  const goofId = "prize-wheel";
  const instanceId = "wheel-run";
  const dir = join(d.profile, "workspace", "goofs", goofId);
  const screen = (label, predicate) => waitFor(async () => {
    const s = await d.rpc("ui.snapshot", { waitMs: 120 });
    return predicate(s) ? s : null;
  }, { label, timeout: 20000, interval: 100 });
  const button = (s, name) => s.elements.find(e => e.role === "button" && e.name === name);
  const click = async name => {
    const s = await screen(name, s => button(s, name)?.disabled === false);
    await d.rpc("ui.click", { target: "path:" + button(s, name).path });
  };
  const entry = (s, n) => s.elements.find(e => e.key?.endsWith(".slices." + (n - 1)));
  const rename = async (n, value) => {
    const s = await screen("editable slice " + n, s => entry(s, n));
    await d.rpc("ui.setInput", { key: entry(s, n).key, value });
  };
  try {
    cpSync(join(repoRoot, "e2e", "fixtures", goofId), dir, { recursive: true });
    const path = join(dir, "controls.ts");
    const source = readFileSync(path, "utf8");
    for (const change of ["max: 65", "max: 3", "max: 2.5"]) {
      writeFileSync(path, source.replace("max: 8", change));
      const invalid = await d.rpc("goofs.validate", { goofId });
      assert(!invalid.ok && invalid.report?.diagnostics.some(d => d.code === "control_collection"),
        "reject " + change + ": " + JSON.stringify(invalid.report?.diagnostics));
    }
    writeFileSync(path, source);
    const valid = await d.rpc("goofs.validate", { goofId });
    assert(valid.ok, JSON.stringify(valid.report?.diagnostics));
    await d.rpc("panel.compile", { goofId });
    await d.rpc("ui.start");
    await d.rpc("ui.resize", { width: 900, height: 700 });
    await click("Library");
    await click("Open Prize Wheel");
    const ready = await screen("default slices", s => entry(s, 4));
    assertNoOverflow(ready, "Wheel settings");
    await assertFieldCentered(d, entry(ready, 2).key);
    await click("Setup options");
    await click("Rename goof");
    await screen("rename goof", s => s.texts.includes("Rename goof"));
    await assertFieldCentered(d, "studio.name");
    await d.rpc("ui.setInput", { key: "studio.name", value: "Призовой круг" });
    await assertFieldCentered(d, "studio.name");
    await click("Cancel name");
    assert(button(ready, "Move Wheel slices 1 up").disabled, "first slice stays in bounds");
    assert(button(ready, "Move Wheel slices 4 down").disabled, "last slice stays in bounds");
    await click("Remove Wheel slices 3");
    await click("Remove Wheel slices 2");
    await screen("minimum enforced", s => button(s, "Remove Wheel slices 1")?.disabled);
    await click("Add entry to Wheel slices");
    await click("Save & rehearse");
    await screen("blank refused", s => s.toasts.some(t => t.title === "Settings not saved"));
    await d.rpc("ui.key", { key: "Escape" });
    const custom = "Encore 🎶, +1";
    await rename(3, custom);
    await rename(1, "Mystery box");
    await click("Move Wheel slices 3 up");
    await click("Move Wheel slices 1 down");
    const chosen = [custom, "Mystery box", "Double points"];
    await click("Save & rehearse");
    const practice = await screen("pinned rehearsal", s => s.rehearsal?.controls?.slices);
    assertEqual(practice.rehearsal.controls.slices, chosen, "saved order");
    await click("Spin wheel");
    await screen("draw from configured slices", s => chosen.some(name => s.texts.includes(name)) &&
      s.rehearsal?.feedback === "Spin wheel" && s.texts.includes("State changed"));
    await click("Rehearsal options");
    await click("Rehearsal details");
    await screen("private spin receipt", s => s.elements.some(e => e.role === "dialog" && e.name === "Rehearsal details") &&
      s.texts.some(t => t.includes("Spin wheel") && t.includes("State changed")));
    await click("Close");
    await click("Rehearsal options");
    await click("End rehearsal");
    await screen("wheel rehearsal ended", s => !s.rehearsal);
    const live = await d.rpc("instances.create", { goofId, id: instanceId, name: "Wheel show" });
    const start = () => d.rpc("instances.start", { instanceId });
    assertEqual((await start()).controls.slices, chosen, "live uses saved slices");
    const ws = await WsClient.connect(d.ready.url.replace(/^http/, "ws") + "/ws/obs/" + instanceId + "?key=" + live.capability);
    try {
      ws.send({ _tag: "hello", ticket: live.capability });
      const frame = await ws.next(m => m?._tag === "controls.snapshot", 5000, "controls snapshot");
      assertEqual(frame.snapshot.values.slices, { _tag: "collection", value: chosen }, "overlay receives all entries");
    } finally {
      ws.close();
    }
    const update = value => d.rpc("instances.controls.set", { instanceId, controlId: "slices", value });
    for (const value of [[], ["one"], ["a", 1], ["a", " "], ["a", "x".repeat(129)], Array(9).fill("a")]) {
      await expectRpcError(update(value), "control_invalid");
    }
    await expectRpcError(update(["a", "a"]), "control_pinned");
    await expectRpcError(d.rpc("instances.event", {
      instanceId, event: { type: "control", id: "slices", value: ["a", "b"] },
    }), "control_pinned");
    await d.rpc("instances.controls.set", { instanceId, controlId: "spin", value: true });
    const current = () => d.rpc("instances.get", { instanceId });
    assertEqual((await current()).state.slices, chosen, "logic receives ordered text array");
    await click("Wheel show");
    const activity = await screen("live spin receipt", s => button(s, "Replay privately: You · Spin wheel") && s.texts.includes("Applied"));
    assert(activity.texts.includes("Control unavailable") && activity.texts.includes("Edit this action in Configure for the next run."),
      "Live distinguishes invalid entries from pinned settings");
    assert(!activity.elements.some(e => e.name?.startsWith("Replay privately: You · Wheel slices")),
      "rejected settings cannot be replayed");
    await click("Configure");
    await screen("reloaded configuration", s => entry(s, 3) && !entry(s, 4));
    await click("Setup options");
    await click("Reset to defaults");
    const prompt = await screen("confirm replacing the wheel draft", s =>
      s.elements.some(e => e.role === "dialog" && e.name === "Reset to defaults?"));
    assert(!entry(prompt, 4), "opening confirmation keeps the current draft");
    await click("Reset to defaults");
    await screen("defaults restored", s => entry(s, 4) && !s.elements.some(e => e.role === "dialog"));
    await click("Save changes");
    await screen("settings saved", s => !s.pending.includes("save-setup") && !entry(s, 4));
    assertEqual((await current()).controls.slices, chosen, "running instance remains pinned");
    await d.rpc("instances.stop", { instanceId });
    assertEqual((await start()).controls.slices, chosen, "resume keeps settings");
    const { checkpointId } = await d.rpc("runner.snapshot", { instanceId });
    await d.rpc("instances.create", { goofId, id: "fresh-wheel", name: "Fresh wheel" });
    const fresh = await d.rpc("instances.start", { instanceId: "fresh-wheel" });
    assertEqual(fresh.controls.slices, ["Encore", "Speed round", "Wild card", "Double points"], "fresh defaults");
    await expectRpcError(d.rpc("runner.restore", { instanceId: "fresh-wheel", checkpointId }), "control_pinned");
    const after = await d.rpc("instances.get", { instanceId: "fresh-wheel" });
    assertEqual(after.controls.slices, fresh.controls.slices, "a rejected checkpoint keeps the pinned collection");
    await d.rpc("instances.stop", { instanceId });
    writeFileSync(path, source.replace("] satisfies", '  { id: "bonus", kind: "toggle", label: "Bonus", default: true },\n] satisfies'));
    await d.rpc("instances.create", { goofId, id: "revised-wheel" });
    const resumed = await start();
    assert(resumed.controls.bonus === true, "resume loads the added control");
    assertEqual(resumed.controls.slices, chosen, "an unrelated new control preserves configured wheel slices");
  } finally {
    await d.close();
  }
}

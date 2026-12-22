import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertNoOverflow, waitFor } from "../lib/util.mjs";

export default async function run() {
  const d = await startDesktop();
  const screen = (label, check) => waitFor(async () => {
    const s = await d.rpc("ui.snapshot", { waitMs: 120 });
    return check(s) ? s : null;
  }, { label, timeout: 20000 });
  const button = (s, name) => s.elements.find(e => e.role === "button" && e.name === name && !e.disabled);
  const click = async name => {
    const s = await screen(name, s => button(s, name));
    await d.rpc("ui.click", { target: "path:" + button(s, name).path });
  };
  try {
    const validation = await d.rpc("goofs.validate", { goofId: "tomato-throw" });
    assert(validation.ok, "Tomato Throw validates " + JSON.stringify(validation.report?.checks?.errors ?? []).slice(0, 500));
    await d.rpc("ui.start");
    await d.rpc("ui.resize", { width: 1280, height: 800 });
    await click("Library");
    await click("Open Tomato Throw");
    const first = await screen("first setup", s => button(s, "Save & rehearse"));
    assertNoOverflow(first, "Tomato Throw setup");
    await click("green");
    await click("Save & rehearse");
    await screen("private copy", s => s.rehearsal?.controls.tomato === "green");
    await click("Send example");
    await screen("one tomato", s => s.rehearsal?.changes.includes("hits: 1"));
    await click("+ Event");
    await click("Channel Points");
    await click("Send event");
    await screen("reward lands three more", s => s.texts.some(t => t.includes("Tomato Barrage")) && s.rehearsal?.changes.includes("hits: 4"));
    await click("Live");
    await click("Start");
    const running = await screen("live starts", s => button(s, "Throw tomato") && button(s, "Events only"));
    assertNoOverflow(running, "Tomato Throw live");
    const id = running.instances.find(i => i.goofId === "tomato-throw").id;
    const current = async () => (await d.rpc("instances.get", { instanceId: id })).state;
    assert((await current()).hits === 0, "fresh live copy");
    await click("Throw tomato");
    await waitFor(async () => (await current()).hits === 1, { label: "bundled controls without editing" });
    await d.rpc("instances.event", { instanceId:id, event:{type:"chat",user:"Ada",text:"just talking"} });
    await d.rpc("instances.event", { instanceId:id, event:{type:"chat",user:"Sam",text:"!tomato"} });
    const filtered = await screen("commands in activity", s => s.texts.includes("Sam:"));
    assert(!filtered.texts.includes("just talking"), "plain chat hidden by default");
    await d.rpc("twitch.emit", { kind: "points", user: "Kai", reward: "Tomato Barrage", points: 250 });
    const reward = await screen("live reward attribution", s => s.texts.includes("Kai:") &&
      s.texts.includes("Redeemed Tomato Barrage (250 points)"));
    assert(!reward.texts.includes("just talking"), "redemptions do not opt into chat");
    assert((await current()).hits === 5, "one manual, one command and three reward hits");
    const events = [
      ["subscription", "Subscribed"], ["raid", "Raided"], ["cheer", "Cheered"],
      ["follow", "Followed"], ["gift", "Gifted"], ["poll", "Poll "],
      ["prediction", "Prediction "], ["stream.online", "Stream went online"],
      ["stream.offline", "Stream went offline"],
    ];
    for (const [kind] of events) await d.rpc("twitch.emit", { kind, user: "Mo" });
    await screen("all event types appear by default", s =>
      events.every(([,label]) => s.texts.some(t => t.startsWith(label))));
    await click("All");
    await screen("chat opt-in", s => s.texts.includes("just talking"));
    await click("Configure");
    await click("red");
    await click("Cancel");
    await click("Stop live goof");
    await screen("stopped", s => button(s,"Resume"));
    await click("Library");
    await click("Open Tomato Throw");
    await click("Begin rehearsal");
    await screen("cancel retained saved choice", s => s.rehearsal?.controls.tomato === "green");
  } finally { await d.close(); }
}
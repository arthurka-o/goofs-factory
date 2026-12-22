import { cpSync, writeFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser } from "../lib/browser.mjs";
import { ensureResourcesStaged, repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertNoOverflow, expectRpcError, waitFor } from "../lib/util.mjs";

function linkedProfile() {
  if (process.platform !== "linux") return undefined;
  // Keep the profile and staged resources at different depths under a shared parent.
  const source = ensureResourcesStaged();
  const base = join(repoRoot, "target", "e2e");
  mkdirSync(base, { recursive: true });
  const profile = mkdtempSync(join(base, "linked-"));
  const resources = join(profile, "resources");
  mkdirSync(resources);
  for (const name of ["goofs", "sidecar.mjs"]) symlinkSync(join(source, name), join(resources, name));
  return profile;
}

export default async function run() {
  const d = await startDesktop({ profile: linkedProfile() });
  let browser;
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
    const setupError = s => s.toasts.find(t => t.title === "Could not check settings");
    const first = await screen("first setup", s => button(s, "Save & rehearse") || setupError(s));
    assert(!setupError(first), "Configure failed: " + setupError(first)?.detail);
    assertNoOverflow(first, "Tomato Throw setup");
    assert(!button(first, "Decrease Tomatoes for !tomato"), "one is the minimum");
    assert(!button(first, "Increase Tomatoes for Tomato Barrage"), "three is the maximum");
    await click("Increase Tomatoes for !tomato");
    await screen("command adjusted", s => button(s, "Decrease Tomatoes for !tomato"));
    await click("Save & rehearse");
    const red = await screen("original rehearsal", s => s.rehearsal?.controls.tomato === "red");
    await click("Throw tomato");
    await screen("original red throw", s => s.rehearsal?.changes.includes("hits: 1"));
    await click("Configure");
    await click("squeak");
    await click("green");
    await click("Save changes");
    const practice = await screen("private copy", s => s.rehearsal?.controls.tomato === "green");
    assert(practice.rehearsal.controls.sound === "squeak", "chosen clip reaches rehearsal");
    assert(practice.rehearsal.id !== red.rehearsal.id, "saving changes replaces the private session");
    const { chat_count, points_count } = practice.rehearsal.controls;
    assert(chat_count === 2 && points_count === 3, "independent arguments for one action");
    assert(practice.texts.includes("Main Scene · Whole scene"), "rehearsal covers the canvas without any setup");
    await click("Change");
    await screen("default scene placement", s => button(s, "Apply to preview"));
    await click("Match a source");
    await click("Webcam");
    await screen("draft target", s => button(s,"Apply to preview") && s.texts.includes("640 × 360 px"));
    await click("Cancel");
    await screen("cancel preserves placement", s => !button(s,"Apply to preview") && s.texts.includes("Main Scene · Whole scene"));
    await click("Change");
    await click("Match a source");
    await click("Webcam");
    const placement = await screen("simulated placement", s => button(s, "Apply to preview"));
    assert(!button(placement, "Add to OBS"), "no live write in rehearsal");
    await click("Apply to preview");
    await screen("camera placement", s => s.texts.includes("Main Scene · Webcam"));
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: {width:960,height:540} });
    const key = JSON.parse(readFileSync(join(d.profile, "service.json"))).install_capability;
    await page.goto(d.ready.url + "/obs/" + practice.rehearsal.id + "?key=" + key);
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__?.isReady());
    const mock = await browser.newPage({ viewport: {width:960,height:540} });
    await mock.goto(page.url()+"&mock=camera");
    await mock.waitForFunction(() => window.__GOOFS_OVERLAY__?.isReady());
    const rect = await mock.locator("#goofs-view-frame").boundingBox();
    assert(rect && [rect.x-624,rect.y-336,rect.width-320,rect.height-180].every(v => Math.abs(v)<1), "private camera crop: "+JSON.stringify(rect));
    await mock.close();
    const splats = n => waitFor(async () => {
      const shot = await page.screenshot({omitBackground:true});
      const visible = await page.evaluate(async png => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(png)], {type:"image/png"}));
        const ctx = new OffscreenCanvas(960, 540).getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        return [[480,270],[135,135],[825,405],[825,135],[135,405],[300,250]].map(([x,y]) => {
          const pixels = ctx.getImageData(x - 60, y - 60, 120, 120).data;
          let green = 0;
          for (let k=0; k<pixels.length; k+=4) {
            if (pixels[k+3] > 128 && pixels[k+1] > pixels[k]) green++;
          }
          return green > 1000;
        });
      }, shot.toString("base64"));
      return visible.every((on,i) => on === (i < n));
    }, {label:"overlay renders " + n + " green tomatoes", timeout:8000});
    await click("Send example");
    await screen("two tomatoes", s => s.rehearsal?.changes.includes("hits: 2"));
    await splats(2);
    await click("+ Event");
    await click("Channel Points");
    await click("Send event");
    await screen("reward lands three more", s => s.texts.some(t => t.includes("Tomato Barrage")) && s.rehearsal?.changes.includes("hits: 5"));
    await splats(5);
    await click("Throw tomato");
    await splats(6);
    await page.reload();
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__?.isReady());
    await splats(6);
    await click("Clear splat");
    await splats(0);
    await click("Throw tomato");
    await splats(1);
    await page.close();
    await click("Live");
    await click("Start");
    const running = await screen("live starts", s => button(s, "Throw tomato") && button(s, "Events only"));
    assertNoOverflow(running, "Tomato Throw live");
    const id = running.instances.find(i => i.goofId === "tomato-throw").id;
    const audience = await fetch(d.ready.url + "/obs/" + id + "?key=" + key + "&mock=camera");
    assert(audience.ok && !(await audience.text()).includes("body::after"), "the simulated scene stays out of Live");
    const current = async () => (await d.rpc("instances.get", { instanceId: id })).state;
    assert((await current()).hits === 0, "fresh live copy");
    for (const value of [0, 1.5, 4, 3]) {
      await expectRpcError(d.rpc("instances.controls.set", {instanceId:id, controlId:"chat_count", value}),
        value === 3 ? "control_pinned" : "control_invalid");
    }
    await expectRpcError(d.rpc("instances.event", {instanceId:id,
      event:{type:"control", id:"chat_count", value:1}}), "control_pinned");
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
    assert((await current()).hits === 6, "one manual, two command and three reward hits");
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
    await click("Decrease Tomatoes for Tomato Barrage");
    await click("red");
    await click("Cancel");
    await click("Configure");
    await click("Decrease Tomatoes for Tomato Barrage");
    await screen("reward adjusted", s => button(s, "Increase Tomatoes for Tomato Barrage"));
    await click("Save changes");
    const counts = async () => (await d.rpc("instances.get", { instanceId:id })).controls;
    assert((await counts()).points_count === 3, "running instance keeps original binding");
    await click("Stop live goof");
    await click("Resume");
    await screen("resumed", s => button(s, "Stop live goof"));
    assert((await counts()).points_count === 3, "resume preserves original binding");
    await click("Stop live goof");
    await screen("stopped", s => button(s,"Resume"));
    await click("Library");
    await click("Open Tomato Throw");
    const next = await screen("new rehearsal", s => s.rehearsal?.controls.tomato);
    const saved = next.rehearsal.controls;
    assert(saved.tomato === "green" && saved.points_count === 2, "saved choice: " + JSON.stringify(saved));
    await click("+ Event");
    await click("Channel Points");
    await click("Send event");
    await screen("new reward count", s => s.rehearsal?.changes.includes("hits: 2"));
    const copy = join(d.profile,"workspace/goofs/tomato-throw");
    cpSync(join(repoRoot,"goofs/tomato-throw"), copy, { recursive:true });
    const manifest = validation.manifest;
    manifest.fingerprints.treeSha256 = "0".repeat(64);
    writeFileSync(join(copy,"manifest.json"), JSON.stringify(manifest));
    await click("Live");
    await click("Resume");
    await screen("stale resume blocked", s => s.toasts.some(t => t.detail?.includes("Start fresh")));
    assert((await current()).hits === 6, "blocked resume retains progress");
    await click("Start fresh");
    const prompt = await screen("confirm fresh version", s => s.confirm?.label === "Start fresh");
    const dialog = prompt.elements.find(e => e.role === "alertdialog");
    const accept = prompt.elements.find(e => e.name === "Start fresh" && e.role === "button" && e.path.startsWith(dialog.path + "/"));
    await d.rpc("ui.click", {target:"path:"+accept.path});
    await screen("checked update starts", s => button(s, "Stop live goof"));
    assert((await current()).hits === 0 && (await counts()).tomato === "green", "fresh start uses checked defaults and saved configuration");
    await click("Stop live goof");
    await click("Resume");
    await screen("updated version resumes", s => button(s, "Stop live goof"));
  } finally { await browser?.close(); await d.close(); }
}
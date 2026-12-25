import { cpSync, writeFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser } from "../lib/browser.mjs";
import { ensureResourcesStaged, repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertFieldCentered, assertNoOverflow, expectRpcError, waitFor } from "../lib/util.mjs";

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
    const scenarios = await d.rpc("runner.scenario", {goofId:"tomato-throw"});
    assert(scenarios.results.length > 0 && scenarios.results.every(s => s.ok), "bundled Tomato Throw scenarios pass");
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
    await screen("saving configurable settings explains the reset", s => button(s, "Save changes") &&
      s.texts.includes("Saving changes resets rehearsal. Running and resumed goofs keep their settings."));
    assert(button(first, "squeak") && button(first, "squish") && button(first, "cartoon"), "recorded and procedural clips share the selector");
    await click("drippy");
    await click("green");
    await click("Save changes");
    const practice = await screen("private copy", s => s.rehearsal?.controls.tomato === "green");
    assert(practice.rehearsal.controls.sound === "drippy", "chosen clip reaches rehearsal");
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
    const privateClip = await page.evaluate(() =>
      JSON.parse(document.getElementById("goofs-overlay-config").textContent).assets.drippy.url);
    const wav = Buffer.from(await (await fetch(d.ready.url + privateClip)).arrayBuffer());
    assert(wav.toString("ascii", 0, 4) === "RIFF" && wav.readUInt32LE(24) === 24000 &&
      wav.length === 44 + 582 * 48, "the final delayed layer sets the PCM duration");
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
    const tellsChat = s => s.texts.some(t => t.includes("Type !tomato in chat") && t.includes("Tomato Barrage"));
    await screen("saved command before starting", tellsChat);
    await click("Configure");
    await click("Edit triggers");
    await click("Disable");
    await screen("draft hides the command", s => button(s, "Enable") && !tellsChat(s));
    await click("Cancel");
    await screen("Cancel restores saved Live instructions", s => button(s, "Start") && tellsChat(s));
    await click("Start");
    const running = await screen("live starts", s => button(s, "Throw tomato") && button(s, "Events only"));
    assertNoOverflow(running, "Tomato Throw live");
    const id = running.instances.find(i => i.goofId === "tomato-throw").id;
    assert((await d.rpc("instances.get", { instanceId: id })).controls.chat_enabled, "Live uses the advertised command");
    const audience = await fetch(d.ready.url + "/obs/" + id + "?key=" + key + "&mock=camera");
    assert(audience.ok && !(await audience.text()).includes("body::after"), "the simulated scene stays out of Live");
    const liveConfig = await fetch(d.ready.url + "/obs/" + id + "?key=" + key).then(r => r.text());
    const live = JSON.parse(liveConfig.match(/<script[^>]+id="goofs-overlay-config"[^>]*>(.*?)<\/script>/s)[1]);
    const clip = await fetch(d.ready.url + live.assets.drippy.url);
    assert(live.audioCues.includes("drippy") && Buffer.from(await clip.arrayBuffer()).equals(wav),
      "fresh Live reproduces the private sound exactly");
    const current = async () => (await d.rpc("instances.get", { instanceId: id })).state;
    assert((await current()).hits === 0, "fresh live copy");
    for (const value of [0, 1.5, 4, 3]) {
      await expectRpcError(d.rpc("instances.controls.set", {instanceId:id, controlId:"chat_count", value}),
        value === 3 ? "control_pinned" : "control_invalid");
    }
    await expectRpcError(d.rpc("instances.event", {instanceId:id,
      event:{type:"control", id:"chat_count", value:1}}), "control_pinned");
    for (const [controlId,value] of [["chat_command","!other"], ["chat_enabled",false], ["cheer_bits",1]]) {
      await expectRpcError(d.rpc("instances.controls.set", {instanceId:id, controlId, value}), "control_pinned");
    }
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
    await waitFor(async () => (await current()).hits === 6, { label:"one manual, two command and three reward hits", timeout:5000 }).catch(async e=>{throw Error(e.message + " " + JSON.stringify(await current()))});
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
    await click("Edit triggers");
    const role = (s,name) => s.elements.find(e => e.role === "checkbox" && e.name === name);
    const editor = await screen("command editor", s => role(s,"Everyone")?.selected);
    assert(editor.elements.filter(e => e.role === "checkbox").length === 4 && !button(editor,"VIPs"), "audience uses independent checkboxes");
    assertNoOverflow(editor, "Trigger editor");
    const set = (key,value) => d.rpc("ui.setInput",{key,value});
    const edit = async (id,value) => {
      const field = editor.elements.find(e => e.key?.endsWith("." + id));
      assert(field, "editable " + id);
      await set(field.key,value);
    };
    await assertFieldCentered(d, editor.elements.find(e => e.key?.endsWith(".chat_command")).key);
    await edit("chat_command","bad command");
    await click("Save changes");
    await screen("invalid command refused", s => s.toasts.some(t => t.title === "Settings not saved" && t.detail.includes("!")));
    await edit("chat_command","!splat");
    await edit("chat_cooldown","30");
    await edit("chat_global_cooldown","10");
    const toggle = name => d.rpc("ui.click",{target:"role:checkbox:"+name});
    const selected = (...roles) => screen("selected: " + roles.join(", "), s =>
      ["Everyone","Subscribers","VIPs","Moderators"].every(name => role(s,name)?.selected === roles.includes(name)));
    await toggle("VIPs");
    await toggle("Moderators");
    await selected("VIPs","Moderators");
    await toggle("Subscribers");
    await selected("Subscribers","VIPs","Moderators");
    await toggle("Moderators");
    await selected("Subscribers","VIPs");
    await toggle("Everyone");
    await selected("Everyone");
    await toggle("Everyone");
    await selected();
    await toggle("Subscribers");
    await toggle("VIPs");
    await selected("Subscribers","VIPs");
    await click("Cheer · 100+ bits · Off");
    await click("Enable");
    const cheer = await screen("cheer enabled", s => button(s,"Cheer · 100+ bits"));
    await set(cheer.elements.find(e => e.key?.endsWith(".cheer_bits")).key,"250");
    await click("Tomato Barrage");
    await click("Choose Twitch reward");
    await click("Splat Pack");
    await screen("linked reward", s => button(s,"Increase Tomatoes for Splat Pack"));
    await click("Save changes");
    await screen("saving new defaults keeps the running command", s => button(s, "Events only") && tellsChat(s));
    const counts = async () => (await d.rpc("instances.get", { instanceId:id })).controls;
    assert((await counts()).points_count === 3, "running instance keeps original binding");
    await click("Stop live goof");
    await click("Resume");
    await screen("resumed", s => button(s, "Stop live goof"));
    assert((await counts()).chat_command === "!tomato", "resume preserves command");
    assert((await counts()).points_count === 3, "resume preserves original binding");
    await click("Stop live goof");
    await screen("stopped", s => button(s,"Resume"));
    await click("Library");
    await click("Open Tomato Throw");
    const next = await screen("new rehearsal", s => s.rehearsal?.controls.tomato);
    const saved = next.rehearsal.controls;
    assert(saved.tomato === "green" && saved.points_count === 2, "saved choice: " + JSON.stringify(saved));
    assert(saved.chat_command === "!splat" && saved.chat_cooldown === 30 && saved.chat_global_cooldown === 10 && saved.chat_audience === "Subscribers or VIPs", "chat rules saved");
    assert(saved.points_reward_id === "mock-splat" && saved.points_reward_title === "Splat Pack", "reward identity saved");
    assert(saved.cheer_bits === 250 && saved.cheer_enabled, "cheer rules saved");
    // The start/stop notifications overlap Send example at 1280×800.
    await d.rpc("ui.key", { key: "Escape" });
    await screen("updated instructions", s => s.texts.some(t => t.includes("Subscribers or VIPs · Type !splat") && t.includes("Cheer 250+ bits")));
    await click("Send example");
    await screen("viewer role explained", s => s.rehearsal?.changes.includes("Viewer role not selected"));
    await click("Viewer details");
    await click("VIP");
    await click("Done");
    await set("practice.message","!tomato");
    await assertFieldCentered(d, "practice.message");
    await click("Send test message");
    await screen("old command tried", s => s.texts.includes("!tomato"));
    await click("Send example");
    await screen("only VIP with new command lands", s => s.rehearsal?.changes.includes("hits: 2"));
    await click("Send example");
    await click("Viewer details");
    await set("practice.user","Blair");
    await click("Tier 1");
    await click("Done");
    await click("Send example");
    await screen("subscriber also qualifies and hits the shared cooldown", s => s.rehearsal?.changes.includes("blocked: 2") && s.rehearsal.changes.includes("Global cooldown"));
    for (const bits of ["249","250"]) {
      await click("+ Event");
      await click("Cheer");
      await set("practice.detail",bits);
      await click("Send event");
      if (bits === "249") await screen("Cheer below threshold", s => s.rehearsal?.changes.includes("Below the minimum"));
    }
    await screen("cooldown and threshold applied", s => s.rehearsal?.changes.includes("hits: 3"));
    await click("+ Event");
    await click("Channel Points");
    await set("practice.detail", "Splat Pack | aim left");
    await click("Send event");
    await screen("reward with viewer text keeps its configured ID", s => s.rehearsal?.changes.includes("hits: 5"));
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
    const redeem = (reward,rewardId) => d.rpc("twitch.emit", {kind:"points", user:"Kai", reward, rewardId});
    await redeem("Splat Pack","mock-barrage");
    await redeem("Splat Pack");
    await redeem("Renamed on Twitch","mock-splat");
    await waitFor(async () => (await current()).hits === 2, {label:"linked reward follows ID, not title"});
    await click("Throw tomato");
    await waitFor(async () => (await current()).hits === 3, {label:"all reward events processed"});
    assert((await current()).rewards === 1, "same title with different or absent ID ignored");
    await screen("wrong reward explained", s => s.texts.some(t => t.includes("Ignored · Different reward")));
    await click("Replay privately: Kai · Redeemed Renamed on Twitch (100 points)");
    const repeated = await screen("private replay retains reward ID", s =>
      s.rehearsal?.feedback.includes("Private replay") && s.rehearsal.changes.includes("hits: 2") && button(s,"Live"));
    assert(repeated.rehearsal.id !== next.rehearsal.id, "starting Live discarded the earlier rehearsal");
    assert((await current()).hits === 3, "replaying a reward leaves Live untouched");
    await click("Live");
    const send = (user, badges) => d.rpc("instances.event", {instanceId:id,event:{type:"chat",user,text:"!splat",badges}});
    await send("Pat", []);
    await screen("Live explains roles", s => s.texts.some(t => t.includes("Viewer role not selected")));
    await send("Vera", ["vip"]);
    await waitFor(async () => (await current()).hits === 5, {label:"VIP live command"});
    await click("Replay privately: Vera · !splat");
    const chatReplay = await screen("chat replay keeps its VIP badge", s => s.rehearsal?.feedback.includes("Vera") &&
      s.rehearsal.changes.includes("hits: 4") && button(s,"Live"));
    assert(chatReplay.rehearsal.id === repeated.rehearsal.id, "replay reuses private progress");
    assert((await current()).hits === 5, "chat replay cannot land on Live");
  } finally { await browser?.close(); await d.close(); }
}

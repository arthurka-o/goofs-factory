import { cpSync, writeFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { chromiumExecutable, launchBrowser } from "../lib/browser.mjs";
import { openOverlayPage } from "../../scripts/debug/overlay.mjs";
import { ensureResourcesStaged, repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertFieldCentered, assertNoOverflow, expectRpcError, waitFor } from "../lib/util.mjs";

function linkedProfile() {
  const base = join(repoRoot, "target", "e2e");
  mkdirSync(base, { recursive: true });
  const profile = mkdtempSync(join(base, "linked-"));
  if (process.platform !== "linux") return profile;
  // Keep the profile and staged resources at different depths under a shared parent.
  const source = ensureResourcesStaged();
  const resources = join(profile, "resources");
  mkdirSync(resources);
  for (const name of ["goofs", "sidecar.mjs"]) symlinkSync(join(source, name), join(resources, name));
  return profile;
}

export default async function run() {
  const profile = linkedProfile();
  const clock = join(profile, "asset-clock");
  const env = { GOOFS_TEST_INLINE_PREVIEW: "1", GOOFS_TEST_OVERLAY_CLOCK: clock };
  const browserPath = process.platform === "linux" && !process.env.GOOFS_CHROMIUM &&
    !process.env.GOOFS_BROWSER && chromiumExecutable();
  const cache = join(profile, "browsers");
  if (browserPath) {
    env.PLAYWRIGHT_BROWSERS_PATH = cache;
    mkdirSync(join(cache, "chromium-1", "chrome-linux"), {recursive: true});
    symlinkSync(browserPath, join(cache, "chromium-1", "chrome-linux", "chrome"));
  }
  let d = await startDesktop({ profile, env });
  let browser;
  const screen = (label, check) => waitFor(async () => {
    const s = await d.rpc("ui.snapshot", { waitMs: 120 });
    return check(s) ? s : null;
  }, { label, timeout: 20000 });
  const item = (s, name, role = "button") => s.elements.find(e => e.role === role && e.name === name && !e.disabled);
  const button = (s, name) => item(s, name);
  const click = async (name, role) => {
    const s = await screen(name, s => item(s, name, role));
    await d.rpc("ui.click", { target: "path:" + item(s, name, role).path });
  };
  const selectEvent = async name => {
    await click("Event");
    // Reopening the dialog animates it from the previous event's height, moving the choices under the pointer.
    let lastY;
    const s = await screen(name + " ready", s => {
      const y = button(s, name)?.rect[1];
      const stable = Math.abs(y - lastY) < 1;
      lastY = y;
      return stable;
    });
    await d.rpc("ui.click", { target: "path:" + button(s, name).path });
    await screen(name + " selected", s => button(s, "Send event"));
  };
  const keyed = (s, key) => s.elements.find(e => e.key === key);
  const keyClick = async key => {
    await screen(key, s => keyed(s, key) && !keyed(s, key).disabled);
    await d.rpc("ui.click", {target:"key:" + key});
  };
  const openChoices = async id => {
    await keyClick("setup-choice:" + id);
    return screen(id + " choices", s => keyed(s, "options:" + id));
  };
  const choose = async (id, value) => {
    await openChoices(id);
    await click(value, "option");
    await screen(id + " = " + value, s => keyed(s, "setup-choice:" + id)?.description === value);
  };
  const checkLibrary = async (label, enabled, disabled) => {
    await click("Library");
    await screen("library search", s => keyed(s, "library.search") && button(s, "Open Tomato Throw"));
    for (const value of [...enabled, ...disabled, ""]) {
      const library = await d.rpc("ui.setInput", { key: "library.search", value });
      const present = !!button(library, "Open Tomato Throw");
      assert(present === !disabled.includes(value), label + ": " + value + " matches=" + present);
      assert(keyed(library, "library.search"), "filter remains editable with no matching rows");
    }
  };
  const liveInstructions = async (label, name = "Copy viewer instructions") => {
    await click("Live options");
    const s = await screen(label, s => button(s, name)?.description);
    const line = button(s, name).description;
    assert(line.includes("Everyone: type !tomato") && line.includes("Redeem Tomato Barrage"), label);
    await d.rpc("ui.key", {key:"Escape"});
    await screen("Live options closed", s => !keyed(s,"studio-options-list"));
  };
  const compact = async (ru, targets) => {
    await d.rpc("settings.set", { key: "ui.language", value: "ru" });
    await screen("Russian Studio " + ru, s => button(s, ru));
    for (const [width, height] of [[480, 700], [681, 700], [735, 852]]) {
      const s = await d.rpc("ui.resize", { width, height });
      const stage = keyed(s, "audience");
      if (stage) {
        const [, , w, h] = stage.rect;
        assert(Math.abs(w - h * 16 / 9) < 1 && h >= 159, "private preview keeps its shape at " + width);
      }
      for (const name of [ru, ...targets]) {
        const e = button(s, name);
        assert(e && e.visible[2] >= e.rect[2] - 0.5 && e.visible[3] >= e.rect[3] - 0.5,
          name + " is fully in view at " + width + " × " + height);
      }
      assertNoOverflow(s, "compact Studio at " + width + " × " + height);
    }
    await d.rpc("ui.resize", { width: 1280, height: 800 });
    await d.rpc("settings.set", { key: "ui.language", value: "en" });
  };
  const inline = (label, check) => screen(label, s => {
    const frame = s.inlinePreview;
    assert(!["Failed", "Unavailable", "MissingShell"].includes(frame?.status), label + ": " + frame?.status);
    return frame?.status === "Ready" && frame.width > 0 && check(frame);
  });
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
    assert(first.texts.includes("Everyone: type !tomato for 1 tomato. Redeem Tomato Barrage for 3 tomatoes."),
      "default viewer wording follows the configured amounts");
    const cheerRule = await d.rpc("ui.click", { target: "key:edit-trigger:cheer" });
    assert(keyed(cheerRule, "enable-trigger:cheer"), "opening a trigger immediately shows its own editor");
    await d.rpc("ui.click", { target: "key:all-settings" });
    const chatRule = await d.rpc("ui.click", { target: "key:edit-trigger:chat" });
    assert(keyed(chatRule, "enable-trigger:chat") && !keyed(chatRule, "enable-trigger:cheer"),
      "switching rules immediately targets the newly selected trigger");
    const menu = await openChoices("chat_count");
    const amounts = menu.elements.filter(e => e.role === "option").map(e => e.name);
    assert(amounts.join() === "1,2,3", "only valid per-command amounts: " + amounts);
    await click("2", "option");
    await screen("command adjusted", s => keyed(s,"setup-choice:chat_count")?.description === "2" &&
      s.texts.includes("Everyone: type !tomato for 2 tomatoes. Redeem Tomato Barrage for 3 tomatoes."));
    await click("All settings");
    await keyClick("edit-trigger:points");
    assert((await screen("reward amount", s => keyed(s, "setup-choice:points_count")))
      .elements.some(e => e.key === "setup-choice:points_count" && e.description === "3"), "reward starts at maximum");
    await click("All settings");
    // A broken automatic installation should not mask the other working browser.
    const staleBrowser = join(cache, "chromium-1", "chrome-linux", "chrome-headless-shell");
    if (browserPath) writeFileSync(staleBrowser, '#!/bin/sh\nprintf X >> "$0.attempts"\nexit 1\n', { mode: 0o700 });
    await click("Save & rehearse");
    const red = await screen("original rehearsal", s => s.rehearsal?.controls.tomato === "red");
    assert(red.texts.includes("Only you can see this chat."), "new private rehearsal starts with a privacy hint");
    const initial = await inline("empty transparent overlay", f => f.visiblePixels === 0);
    if (browserPath) {
      assert(readFileSync(staleBrowser + ".attempts", "utf8") === "X", "the broken browser was attempted exactly once");
      renameSync(staleBrowser, staleBrowser + ".retired");
    }
    assert(initial.rehearsal.muted, "preview starts muted");
    assert(initial.texts.includes("hits") && !initial.texts.includes("splats"), "rehearsal shows the cumulative hit total beside the overlay");
    assert(initial.panelShortcuts.some(a => a.action === "action.throw") &&
      button(initial, "Throw tomato").rect[3] >= 44 && button(initial, "Clear splat").rect[3] >= 44,
      "the untouched example exposes the authored rehearsal panel and its shortcuts");
    assert(initial.previewHelpers.length === 1, "one private renderer owns the transparent frame");
    await compact("Отправить пример", ["Бросить помидор", "Убрать пятна", "Проверить сценарий"]);
    await inline("full scene after resizing", f => f.width === initial.inlinePreview.width);
    await d.rpc("ui.key", { key: initial.panelShortcuts.find(a => a.action === "action.throw").spec });
    await screen("original red throw", s => s.rehearsal?.changes.includes("hits: 1"));
    const hit = await inline("private splat over a transparent scene", f => f.visiblePixels > 50 && f.visiblePixels < f.width * f.height / 2);
    assert(hit.texts.includes("hit") && !hit.texts.includes("Hits"), "one hit uses the singular label");
    await click("Expand private preview");
    const large = await inline("expanded private overlay", f => f.width > 1150 && f.visiblePixels > 50);
    assert(large.rehearsal.id === red.rehearsal.id && large.previewHelpers[0] === initial.previewHelpers[0],
      "expansion keeps the same renderer and session");
    await d.rpc("ui.key", { key: "Escape" });
    await inline("restored private overlay", f => f.width === initial.inlinePreview.width && f.visiblePixels > 50);
    await click("Configure");
    await screen("saving configurable settings explains the reset", s => button(s, "Save changes") &&
      s.texts.includes("Saving resets rehearsal. Running and resumed goofs keep their settings."));
    await keyClick("setup-attach:sound");
    await screen("attach audio directly", s => keyed(s, "setup-browse"));
    await click("Close");
    const clips = await openChoices("sound");
    assert(["Squeak","Squish","Cartoon"].every(name => item(clips, name, "option")), "recorded and procedural clips share the selector");
    await click("Drippy", "option");
    await choose("tomato","Green tomato");
    await click("Save changes");
    const practice = await screen("private copy", s => s.rehearsal?.controls.tomato === "green");
    assert(practice.rehearsal.controls.sound === "drippy", "chosen clip reaches rehearsal");
    assert(practice.rehearsal.id !== red.rehearsal.id, "saving changes replaces the private session");
    const { chat_count, points_count } = practice.rehearsal.controls;
    assert(chat_count === 2 && points_count === 3, "independent arguments for one action");
    assert(practice.texts.includes("Whole scene"), "rehearsal covers the canvas without any setup");
    await inline("new rehearsal has no previous splat", f => f.visiblePixels === 0);
    await click("Change placement in private preview");
    const placement = await screen("default scene placement", s => button(s, "Apply to preview"));
    assert(!button(placement, "Add to OBS"), "no live write in rehearsal");
    assert(placement.texts.includes("Showing one example tomato while you place the overlay.") &&
      placement.inlinePreview.visiblePixels === 0 && placement.rehearsal.messages === 0,
      "the placement guide is labelled and leaves the overlay and runner empty");
    assertNoOverflow(placement, "placement editor");
    await compact("Применить к предпросмотру", ["Отмена"]);
    await click("Webcam", "radio");
    await screen("draft target", s => button(s,"Apply to preview") && s.texts.includes("640 × 360 px"));
    await click("Cancel");
    await screen("cancel preserves placement", s => !button(s,"Apply to preview") && s.texts.includes("Whole scene"));
    await click("Change placement in private preview");
    await click("Webcam", "radio");
    await click("Apply to preview");
    await screen("camera placement", s => !button(s,"Apply to preview") && s.texts.includes("Webcam"));
    const applied = await inline("camera is one third of the scene width", f => Math.abs(f.width * 3 - initial.inlinePreview.width) < 4);
    assert(!applied.texts.some(t => t.includes("example tomato")) && applied.inlinePreview.visiblePixels === 0,
      "Apply removes the placement guide without creating a real hit");
    browser = await launchBrowser();
    const key = JSON.parse(readFileSync(join(d.profile, "service.json"))).install_capability;
    const open = async (id, suffix = "") => {
      const context = await browser.newContext({ viewport: { width: 960, height: 540 } });
      const overlay = await openOverlayPage(context, d.ready.url + "/obs/" + id + "?key=" + key + suffix, { secrets: [key] });
      assert(overlay.ready && !overlay.overlayError, "Tomato overlay mounted: " + (overlay.readyError ?? ""));
      return overlay.page;
    };
    const page = await open(practice.rehearsal.id);
    const privateClip = await page.evaluate(() =>
      JSON.parse(document.getElementById("goofs-overlay-config").textContent).assets.drippy.url);
    const wav = Buffer.from(await (await fetch(d.ready.url + privateClip)).arrayBuffer());
    assert(wav.toString("ascii", 0, 4) === "RIFF" && wav.readUInt32LE(24) === 24000 &&
      wav.length === 44 + 582 * 48, "the final delayed layer sets the PCM duration");
    const mock = await open(practice.rehearsal.id, "&mock=camera");
    const rect = await mock.locator("#goofs-view-frame").boundingBox();
    assert(rect && [rect.x-624,rect.y-336,rect.width-320,rect.height-180].every(v => Math.abs(v)<1), "private camera crop: "+JSON.stringify(rect));
    const health = readFileSync(join(repoRoot, "apps/desktop/src/rune_ui/preview/health.js"), "utf8");
    const failures = [{ probe: mock, kind: "refused" }, { probe: await open(practice.rehearsal.id), kind: "stalled" }];
    for (const test of failures) {
      const { probe, kind } = test;
      assert(await probe.evaluate(health) === 1, kind + " image probe starts healthy");
      const original = await probe.evaluate(() =>
        JSON.parse(document.getElementById("goofs-overlay-config").textContent).assets.green.url);
      // Let the real expired request and page renewal through. Intercept only the fresh image ticket.
      await probe.route(u => u.pathname === original.split("?")[0] && u.pathname + u.search !== original, route => {
        test.retried = true;
        if (kind === "refused") return route.fulfill({ status: 403, body: "denied" });
        // Leave the request paused until the shell cancels it.
      });
    }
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
    writeFileSync(clock, "7");
    assert((await fetch(d.ready.url + privateClip)).status === 403, "the original private ticket really expired");
    await click("Send example");
    await Promise.all(failures.map(async test => {
      const { probe, kind } = test;
      await waitFor(async () => test.retried && await probe.evaluate(health) === -1,
        { label: kind + " image fails the preview before the bridge timeout", timeout: 9500, interval: 100 });
      assert(await probe.evaluate(() => window.__GOOFS_OVERLAY__.getHealth().some(e => e.kind === "asset")),
        kind + " image reports an asset failure");
      await probe.context().close();
    }));
    await screen("two tomatoes", s => s.rehearsal?.changes.includes("hits: 2"));
    await splats(2);
    const renewed = await inline("two splats in the camera area", f => f.visiblePixels > 30 && f.visiblePixels < f.width * f.height / 2);
    assert(renewed.rehearsal.id === practice.rehearsal.id && renewed.previewHelpers.length === 1,
      "the idle inline preview renders newly requested images without restarting rehearsal");
    await selectEvent("Channel Points");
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
    await inline("clear removes all inline splats", f => f.visiblePixels === 0);
    await click("Throw tomato");
    await splats(1);
    await click("Live");
    const ready = await screen("before starting", s => keyed(s,"start-goof") && s.texts.includes("Before you start"));
    assertNoOverflow(ready, "live checklist");
    assert(ready.obsConnected ? ready.texts.includes("OBS connected") : button(ready, "Connect OBS"),
      "ready shows OBS separately from starting the goof");
    assert(button(ready, "Start with manual controls") && ready.texts.includes("Twitch needs access"),
      "a connected account without trigger access offers a manual start");
    const resume = "Resume with manual controls";
    assert(!ready.inlinePreview, "Live leaves the private renderer");
    await screen("private renderer and its browser children exit", s => s.previewHelpers.length === 0);
    await liveInstructions("saved command before starting", "Copy default instructions");
    await click("Configure");
    await keyClick("edit-trigger:chat");
    await keyClick("enable-trigger:chat");
    await screen("draft hides the command", s => s.texts.includes("Viewers can’t use this trigger while it’s off.") &&
      s.texts.some(t => t.includes("Redeem Tomato Barrage") && !t.includes("!tomato")));
    await click("Cancel");
    await screen("Live after Cancel", s => keyed(s,"start-goof"));
    await liveInstructions("Cancel restores saved Live instructions", "Copy default instructions");
    await keyClick("start-goof");
    const running = await screen("live starts", s => button(s, "Throw tomato") && button(s, "Events only"));
    await page.waitForFunction(() => {
      const api = window.__GOOFS_OVERLAY__;
      return api.phase === "disposed" && !api.isReady() && !document.getElementById("goofs-view-frame");
    }, null, { timeout: 5000 });
    await splats(0);
    await page.close();
    assertNoOverflow(running, "Tomato Throw live");
    assert(running.texts.some(t => t.includes("Manual only")) &&
      running.texts.includes("Viewers can’t trigger this goof on Twitch."), "Live explains missing viewer access");
    assert(running.texts.includes("hits") && running.texts.includes("splats"), "Live shows both progress and the number of splats");
    for (const name of ["Throw tomato", "Clear splat"]) {
      const action = button(running, name);
      assert(action.rect[3] >= 84 && action.rect[2] >= 225 && action.description?.includes("Shortcut"),
        name + " is a large live control with a working panel binding: " + action.rect);
    }
    await compact("Только события", ["Остановить гуф", "Бросить помидор", "Убрать пятна", "Сведения о событиях"]);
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
    const watch = await open(id);
    let renewals = 0;
    watch.on("request", r => {
      if (r.resourceType() === "fetch" && new URL(r.url()).pathname === "/obs/" + id) renewals++;
    });
    writeFileSync(clock, "14");
    assert((await fetch(d.ready.url + live.assets.green.url)).status === 403, "the original Live ticket expired");
    await click("Throw tomato");
    await waitFor(async () => (await current()).hits === 1, { label: "bundled controls without editing" });
    await watch.waitForFunction(() => window.__GOOFS_OVERLAY__.getAudioEvents().some(e =>
      e.type === "play" && e.cue === "drippy" && e.code === "played" && e.ok));
    const image = watch.frameLocator("iframe").locator("img").first();
    await image.waitFor({ state: "visible" });
    await waitFor(() => image.evaluate(node => node.complete && node.naturalWidth > 0),
      { label: "Live image bytes loaded after idle" });
    assert(renewals === 1 && await watch.evaluate(() => window.__GOOFS_OVERLAY__.getHealth().every(e =>
      !["asset", "audio", "view", "host", "socket"].includes(e.kind))),
      "Live loads fresh graphics and sound with a single in-place ticket renewal");
    await watch.close();
    await screen("Live shows one hit and one splat", s => s.texts.includes("hit") && s.texts.includes("splat"));
    await d.rpc("instances.event", { instanceId:id, event:{type:"chat",user:"Ada",text:"just talking"} });
    await d.rpc("instances.event", { instanceId:id, event:{type:"chat",user:"Sam",text:"!tomato"} });
    const filtered = await screen("commands in activity", s => s.texts.includes("Sam"));
    assert(!filtered.texts.includes("just talking"), "plain chat hidden by default");
    await d.rpc("twitch.emit", { kind: "points", user: "Kai", reward: "Tomato Barrage", points: 250 });
    const reward = await screen("live reward attribution", s => s.texts.includes("Kai") &&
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
    await keyClick("edit-trigger:points");
    await choose("points_count", "2");
    await click("All settings");
    await choose("tomato","Red tomato");
    await click("Cancel");
    await click("Configure");
    await keyClick("edit-trigger:points");
    await screen("cancel did not change defaults", s => keyed(s, "setup-choice:points_count")?.description === "3");
    await choose("points_count", "2");
    await click("All settings");
    await keyClick("edit-trigger:chat");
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
    const invalid = text => screen("invalid draft refused", s => keyed(s, "save-setup")?.disabled &&
      keyed(s, "copy-setup")?.disabled && s.elements.some(e => e.role === "alert" && e.text?.includes(text)));
    await edit("chat_command","bad command");
    await invalid("Start with !");
    await edit("chat_command","!splat");
    await edit("chat_cooldown","");
    await invalid("Enter a whole number");
    await edit("chat_cooldown","99999999");
    await invalid("Enter a whole number");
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
    const combined = await selected("Subscribers","VIPs");
    assert(combined.texts.some(t => t.includes("Subscribers or VIPs: type !splat for 2 tomatoes.")),
      "the viewer instructions describe either selected role, not both");
    await toggle("Everyone");
    await selected("Everyone");
    await toggle("Everyone");
    const nobody = await selected();
    assert(nobody.texts.some(t => t.includes("No one can use this command")), "clearing all roles admits nobody");
    await toggle("Subscribers");
    await toggle("VIPs");
    await selected("Subscribers","VIPs");
    await click("All settings");
    await keyClick("edit-trigger:cheer");
    await keyClick("enable-trigger:cheer");
    const cheer = await screen("cheer enabled", s => s.texts.some(t => t.includes("Cheer 100+ bits")));
    await set(cheer.elements.find(e => e.key?.endsWith(".cheer_bits")).key,"250");
    await click("All settings");
    await keyClick("edit-trigger:points");
    await click("Choose Twitch reward");
    await click("Splat Pack");
    await screen("linked reward", s => s.texts.some(t => t.includes("Redeem Splat Pack")));
    await click("Save changes");
    await screen("new defaults saved", s => button(s, "Events only"));
    await liveInstructions("saving new defaults keeps the running command");
    await checkLibrary("a running goof takes precedence", ["!tomato", "Tomato Barrage"], ["!splat", "Splat Pack"]);
    const second = { instanceId: "second-tomatoes" };
    await d.rpc("instances.create", { ...second, goofId: "tomato-throw", name: "Another throw" });
    const another = await d.rpc("instances.start", second);
    assert(another.controls.chat_command === "!splat", "the second instance has the new command");
    await screen("both runs are active", s => s.instances.filter(i => i.status === "running").length === 2);
    for (const [command, run] of [["!tomato", id], ["!splat", second.instanceId]]) {
      const match = await d.rpc("ui.setInput", { key: "library.search", value: command });
      assert(button(match, "Open Tomato Throw"), "search finds the active " + command + " run");
      await click("Open Tomato Throw");
      await screen("search opens the matching " + command + " run", s => s.focus.instanceId === run && button(s, "Events only"));
      await click("Library");
      await screen("search again", s => keyed(s, "library.search"));
    }
    await click("Home");
    await click("Open Tomato Throw");
    const homeRun = await screen("Home opens Live", s => button(s, "Events only"));
    assert(homeRun.focus.instanceId === id, "Home ignores the Library's !splat filter");
    await click("Library");
    const manage = async () => {
      await click("Manage Tomato Throw");
      await screen("Manage the !splat run", s => keyed(s, "library-actions") && button(s, "Stop"));
    };
    for (const action of ["Live controls", "Configure"]) {
      await manage();
      await click(action);
      if (action === "Configure") {
        const draft = await screen("Configure from Manage", s => keyed(s, "save-setup"));
        assert(draft.focus.instanceId === second.instanceId, "Configure belongs to the !splat run");
        await click("Cancel");
      }
      const owner = await screen(action + " opens Live", s => button(s, "Events only"));
      assert(owner.focus.instanceId === second.instanceId, action + " returns to the !splat run");
      await click("Library");
    }
    await manage();
    await click("Open overlay in browser");
    const overlay = await screen("Manage opens the overlay", s => s.toast?.title === "Overlay ready");
    assert(new URL(overlay.toast.detail).pathname === "/obs/" + second.instanceId,
      "Manage opens the !splat overlay");
    await manage();
    await d.rpc("instances.stop", second);
    const stale = await screen("selected run stops outside Manage", s =>
      s.instances.some(i => i.id === second.instanceId && i.status === "stopped"));
    assert(!button(stale, "Stop") && stale.texts.includes("The selected instance changed. Reopen it and try again."),
      "an open menu cannot switch Stop to the !tomato sibling");
    await d.rpc("ui.key", { key: "Escape" });
    await d.rpc("instances.start", second);
    await screen("both runs are active again", s => s.instances.filter(i => i.status === "running").length === 2);
    await manage();
    await click("Stop");
    const stopped = await screen("Manage stops one run", s => s.instances.some(i => i.status === "stopped"));
    assert(stopped.instances.some(i => i.id === second.instanceId && i.status === "stopped") &&
      stopped.instances.some(i => i.id === id && i.status === "running"), "Manage stops only the !splat run");
    await d.rpc("instances.delete", second);
    await d.rpc("ui.setInput", { key: "library.search", value: "" });
    await screen("return to the original run", s => s.instances.length === 1 && s.instances[0].id === id);
    await click("Open Tomato Throw");
    await screen("back to active controls", s => button(s, "Events only"));
    const counts = async () => (await d.rpc("instances.get", { instanceId:id })).controls;
    assert((await counts()).points_count === 3, "running instance keeps original binding");
    await click("Stop live goof");
    await screen("saved controls before resume", s => button(s, resume));
    await click("Live options");
    const savedMenu = await screen("saved run instructions distinguished from defaults",
      s => button(s, "Copy default instructions")?.description);
    const defaults = button(savedMenu, "Copy default instructions").description;
    assert(defaults.includes("!splat") && defaults.includes("Splat Pack") &&
      !button(savedMenu, "Copy viewer instructions") &&
      savedMenu.texts.includes("These defaults apply to Start fresh. Instructions for the saved run are unavailable until you resume."),
      "defaults cannot be mistaken for resumed triggers");
    await d.rpc("ui.key", {key:"Escape"});
    await screen("Live options closed", s => !keyed(s,"studio-options-list"));
    await click(resume);
    await screen("resumed", s => button(s, "Stop live goof"));
    await liveInstructions("Resume restores the original viewer instructions");
    assert((await counts()).chat_command === "!tomato", "resume preserves command");
    assert((await counts()).points_count === 3, "resume preserves original binding");
    await click("Stop live goof");
    await screen("stopped", s => button(s,resume));
    await click("Home");
    await screen("Home avoids a role-restricted command", s => s.texts.includes("Try a throw with the manual controls."));
    await checkLibrary("stopped goof uses saved defaults", ["!SPLAT", "splat pack"], ["!tomato", "Tomato Barrage"]);
    await browser.close();
    browser = null;
    await d.close({ keepProfile: true });
    d = await startDesktop({ profile });
    await d.rpc("ui.start");
    await checkLibrary("search after restarting", ["!splat", "Splat Pack"], ["!tomato", "Tomato Barrage"]);
    await click("Open Tomato Throw");
    const next = await screen("new rehearsal", s => s.rehearsal?.controls.tomato);
    const saved = next.rehearsal.controls;
    assert(saved.tomato === "green" && saved.points_count === 2, "saved choice: " + JSON.stringify(saved));
    assert(saved.chat_command === "!splat" && saved.chat_cooldown === 30 && saved.chat_global_cooldown === 10 && saved.chat_audience === "Subscribers or VIPs", "chat rules saved");
    assert(saved.points_reward_id === "mock-splat" && saved.points_reward_title === "Splat Pack", "reward identity saved");
    assert(saved.cheer_bits === 250 && saved.cheer_enabled, "cheer rules saved");
    await d.rpc("ui.key", { key: "Escape" });
    await screen("updated instructions", s => s.texts.some(t => t.includes("Subscribers or VIPs: type !splat") && t.includes("Cheer 250+ bits")));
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
      await selectEvent("Cheer");
      await set("practice.detail",bits);
      await click("Send event");
      if (bits === "249") await screen("Cheer below threshold", s => s.rehearsal?.changes.includes("Below the minimum"));
    }
    await screen("cooldown and threshold applied", s => s.rehearsal?.changes.includes("hits: 3"));
    await selectEvent("Channel Points");
    await set("practice.detail", "Splat Pack | aim left");
    await click("Send event");
    await screen("reward with viewer text keeps its configured ID", s => s.rehearsal?.changes.includes("hits: 5"));
    const copy = join(d.profile,"workspace/goofs/tomato-throw");
    cpSync(join(repoRoot,"goofs/tomato-throw"), copy, { recursive:true });
    const manifest = validation.manifest;
    manifest.fingerprints.treeSha256 = "0".repeat(64);
    writeFileSync(join(copy,"manifest.json"), JSON.stringify(manifest));
    await click("Live");
    await click(resume);
    await screen("stale resume blocked", s => s.toasts.some(t => t.detail?.includes("Start fresh")));
    assert((await current()).hits === 6, "blocked resume retains progress");
    const startFresh = async () => {
      await click("Start fresh");
      const prompt = await screen("confirm fresh version", s => s.confirm?.label === "Start fresh");
      const dialog = prompt.elements.find(e => e.role === "alertdialog");
      const accept = prompt.elements.find(e => e.name === "Start fresh" && e.role === "button" && e.path.startsWith(dialog.path + "/"));
      await d.rpc("ui.click", {target:"path:"+accept.path});
      await screen("checked update starts", s => button(s, "Stop live goof"));
    };
    await startFresh();
    assert((await current()).hits === 0 && (await counts()).tomato === "green", "fresh start uses checked defaults and saved configuration");
    await click("Stop live goof");
    await click(resume);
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
    await click("Library");
    await click("Open Chat Chaos Meter");
    await screen("focus another goof", s => s.focus.goofId === "chat-chaos-meter" && s.rehearsal?.goofId === "chat-chaos-meter");
    await checkLibrary("the running command stays searchable from another goof", ["!splat", "Splat Pack"], ["!tomato"]);
    await click("Open Tomato Throw");
    await screen("return to running custom command", s => button(s, "Events only"));
    await click("Stop live goof");
    await screen("stopped before editing defaults", s => !s.instances.some(i => i.status === "running"));
    const disableChat = async () => {
      await click("Configure");
      await keyClick("edit-trigger:chat");
      await keyClick("enable-trigger:chat");
      await screen("command switched off in draft", s => s.texts.some(t => t.includes("while it’s off.")));
    };
    await disableChat();
    await checkLibrary("leaving Configure discards the draft", ["!splat", "Splat Pack"], []);
    await click("Open Tomato Throw");
    await screen("reopened saved copy", s => s.workspace === "Rehearse" && s.rehearsal?.controls.chat_enabled);
    await disableChat();
    await click("Save changes");
    const off = await screen("off in rehearsal", s => s.workspace === "Rehearse" && s.rehearsal?.controls.chat_enabled === false);
    assert(!button(off, "Send example"), "rehearsal no longer suggests the inactive command");
    await checkLibrary("disabled command stays out of search", ["Splat Pack"], ["!splat", "!tomato"]);
    await click("Open Tomato Throw");
    await click("Configure");
    await keyClick("edit-trigger:points");
    await keyClick("enable-trigger:points");
    await screen("only the enabled Cheer is advertised", s => s.texts.some(t => t.startsWith("Cheer 250+ bits for ") && !t.includes("Redeem ")));
    await click("Save changes");
    await screen("reward switch saved", s => s.workspace === "Rehearse" && s.rehearsal?.controls.points_reward_id === "mock-splat");
    await selectEvent("Channel Points");
    await set("practice.detail", "Splat Pack");
    await click("Send event");
    await screen("Studio stops the reward in rehearsal", s => s.rehearsal?.changes.includes("Ignored · Trigger is off"));
    await checkLibrary("disabled reward stays out of search", [], ["Splat Pack", "!splat"]);
    await click("Open Tomato Throw");
    await click("Live");
    await startFresh();
    await redeem("Renamed on Twitch", "mock-splat");
    await screen("Studio stops the reward by ID in Live", s => s.texts.some(t => t.includes("Ignored · Trigger is off")));
    await click("Throw tomato");
    await waitFor(async () => (await current()).hits === 1, {label:"manual throw remains independent"});
    assert((await current()).rewards === 0, "disabled reward never reached the goof");
  } finally { await browser?.close(); await d.close(); }
}

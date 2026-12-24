import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser } from "../lib/browser.mjs";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, assertNoOverflow, waitFor } from "../lib/util.mjs";

export default async function run() {
  const d = await startDesktop();
  let browser;
  const goofId = "audio-matrix";
  const dir = join(d.profile, "workspace", "goofs", goofId);
  const screen = (label, predicate) => waitFor(async () => {
    const s = await d.rpc("ui.snapshot", { waitMs: 120 });
    return predicate(s) ? s : null;
  }, { label, timeout: 25000, interval: 100 });
  const button = (s, name) => s.elements.find(e => e.role === "button" && e.name === name && !e.disabled);
  const click = async name => {
    const s = await screen(name, s => button(s, name));
    await d.rpc("ui.click", { target: "path:" + button(s, name).path });
  };
  try {
    cpSync(join(repoRoot, "e2e", "fixtures", goofId), dir, { recursive: true });
    const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    for (const name of ["sun", "moon"]) writeFileSync(join(dir, "assets", name + ".png"), pixel);
    const defs = [
      { id: "play", kind: "button", label: "Play clip" },
      { id: "cue", group: "ready.audio", kind: "select", label: "Winner", options: ["chime", "long", "sun", "missing"], default: "chime" },
      { id: "portrait", group: "ready.image", kind: "select", label: "Face", options: ["sun", "moon", "long"], default: "sun" },
      { id: "host", group: "ready.voice", kind: "select", label: "Announcer", options: ["Moss", "River"], default: "Moss" },
      { id: "looping", group: "ready.setting", kind: "toggle", label: "Repeat", default: false },
    ];
    writeFileSync(join(dir, "controls.ts"), `export const controls = ${JSON.stringify(defs)};`);
    const metadata = join(dir, "goof.json");
    writeFileSync(metadata, JSON.stringify({ ...JSON.parse(readFileSync(metadata, "utf8")), panel: "panel.tsx" }));
    writeFileSync(join(dir, "panel.tsx"), `import { ui } from "@goofs/goof-sdk";
export default function Panel() {
  return <ui.screen title="Audio Matrix">
    <ui.button label="Play clip" action="action.play" variant="primary-tile" image="sun" />
    <ui.text bind="state.phase" />
  </ui.screen>;
}`);
    const validation = await d.rpc("goofs.validate", { goofId });
    assert(validation.ok, "setting definitions validate: " + JSON.stringify(validation.report?.diagnostics ?? []).slice(0, 900));
    await d.rpc("panel.compile", { goofId });
    const second = join(d.profile, "workspace", "goofs", "other-board");
    cpSync(dir, second, { recursive: true });
    const sounds = JSON.parse(readFileSync(join(repoRoot, "goofs", "tomato-throw", "sounds.json"), "utf8"));
    writeFileSync(join(second, "sounds.json"), JSON.stringify([{ ...sounds[0], id: "win" }]));
    const single = defs.map(def => def.id === "cue" ? { ...def, id: "win_sound", options: ["win"], default: "win" } : def);
    single.push({ id: "rounds", kind: "collection", label: "Rounds", group: "ready.setting", min: 2, max: 4, default: ["win", "lose"] });
    writeFileSync(join(second, "controls.ts"), `export const controls = ${JSON.stringify(single)};`);
    writeFileSync(join(second, "logic.ts"), `import { defineGoof } from "@goofs/goof-sdk";
export default defineGoof({
  name: "other-board", initialState: { phase: "idle", seq: 0 },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "control" && event.id === "play") {
        const cue = String(ctx.controls.win_sound);
        if (String(ctx.controls.rounds) !== "win,lose") break;
        try {
          await (ctx as typeof ctx & { updateControl(id: string, value: string[]): Promise<void> }).updateControl("rounds", ["a", "b"]);
          break;
        } catch { /* Collections are fixed for the run. */ }
        await ctx.audio.play({ cue, volume: 0.7 });
        await ctx.setState({ phase: cue });
      }
    }
  },
});`);
    writeFileSync(join(second, "logic.test.ts"), `export const scenarios = [{ id: "defaults", steps: [{
      event: { type: "control", id: "play", value: true, atMs: 1 }, expect: [{ path: "phase", equals: "win" }]
    }] }];`);
    writeFileSync(join(second, "goof.json"), JSON.stringify({
      ...JSON.parse(readFileSync(metadata, "utf8")), id: "other-board", name: "Other Board",
      integrations: ["audio"], permissions: [{ action: "audio.play", resource: "audio/win", effect: "allow" }],
    }));
    const secondCheck = await d.rpc("goofs.validate", { goofId: "other-board" });
    assert(secondCheck.ok, "the default and pinned collection match Live: " + JSON.stringify([secondCheck.report?.diagnostics, secondCheck.report?.tests]).slice(0, 750));
    assert((await d.rpc("runner.scenario", { goofId: "other-board" })).ok, "the default cue works without setup");
    await d.rpc("ui.start");
    await d.rpc("ui.resize", { width: 900, height: 700 });
    await click("Library");
    await click("Open Audio Matrix");
    const ready = await screen("filtered setup", s => button(s, "moon"));
    assertNoOverflow(ready, "Ready settings");
    for (const name of ["long", "sun"]) {
      assertEqual(ready.elements.filter(e => e.role === "button" && e.name === name).length, 1, "media type filter " + name);
    }
    assert(!button(ready, "missing"), "absent assets cannot be assigned");
    for (const name of ["long", "moon", "River", "On"]) await click(name);
    const config = async (id, key) => {
      const html = await (await fetch(`${d.ready.url}/obs/${id}?key=${key}`)).text();
      return JSON.parse(html.match(/id="goofs-overlay-config">([^<]+)<\/script>/)[1]);
    };
    const custom = join(d.profile, "celebration.wav");
    const portrait = join(d.profile, "portrait.png");
    const wave = readFileSync(join(dir, "assets", "chime.wav"));
    wave[50] ^= 12;
    writeFileSync(custom, wave);
    writeFileSync(portrait, pixel);
    const importPath = async path => {
      await d.rpc("ui.setInput", { key: "media.path", value: path });
      await click("Import path");
    };
    await click("Choose audio");
    await importPath(portrait);
    await screen("reject image as audio", s => s.toasts.some(t => t.title === "Media not assigned"));
    await importPath(custom);
    const imported = await screen("audio assigned", s => s.texts.includes("Using celebration"));
    assertNoOverflow(imported, "local media");
    await click("Close library");
    await click("Choose image");
    await importPath(portrait);
    await screen("portrait assigned", s => s.texts.includes("Using portrait"));
    writeFileSync(custom, "changed after import");
    writeFileSync(portrait, "changed after import");
    const key = JSON.parse(readFileSync(join(d.profile, "service.json"))).install_capability;
    const bytes = async asset => {
      const response = await fetch(d.ready.url + asset.url);
      assertEqual(response.status, 200, "authorized media request");
      assertEqual(response.headers.get("cache-control"), "no-store", "private media stays out of browser caches");
      return Buffer.from(await response.arrayBuffer());
    };
    await click("Save & rehearse");
    const chosen = c => c?.cue === "long" && c.portrait === "moon" && c.host === "River" && c.looping;
    const rehearsal = await screen("private copy uses assignments", s => chosen(s.rehearsal?.controls));
    const privateBoot = await config(rehearsal.rehearsal.id, key);
    assertEqual(privateBoot.audioEnabled, false, "private pads rehearse silently");
    assert((await bytes(privateBoot.assets.long)).equals(wave), "rehearsal uses copied sound");
    assert((await bytes(privateBoot.assets.moon)).subarray(1,4).toString() === "PNG", "rehearsal uses copied image");
    assert(!JSON.stringify(privateBoot).includes("celebration"), "file names stay private");
    assert(!button(rehearsal, "Face: sun"), "assignment stays in Ready");
    await click("Play clip");
    await screen("rehearsal triggers the assigned cue", s => s.texts.includes("assigned-long"));
    await click("More options");
    await click("Reset rehearsal");
    await screen("reset preserves setup", s => chosen(s.rehearsal?.controls) && s.texts.includes("idle"));
    await click("End rehearsal");
    const created = await d.rpc("instances.create", { goofId, id: "setup-run", name: "Configured pads" });
    assertEqual((await fetch(d.ready.url + privateBoot.assets.long.url)).status, 404, "ending rehearsal revokes media");
    const sibling = await d.rpc("instances.create", { goofId, id: "unassigned" });
    const live = await d.rpc("instances.start", { instanceId: "setup-run" });
    assert(chosen(live.controls), "live starts with the same configuration");
    const pinned = (await config("setup-run",created.capability)).assets.long;
    assert((await bytes(pinned)).equals(wave), "live uses assigned audio");
    const file = pinned.url.split("?")[0].split("/").at(-1);
    const unauthorized = await fetch(d.ready.url + "/obs/unassigned/assets/" + file + "?key=" + sibling.capability);
    assertEqual(unauthorized.status, 404, "another instance's capability cannot read imported media");
    browser = await launchBrowser();
    const page = await browser.newPage();
    await page.goto(d.ready.url + "/obs/setup-run?key=" + created.capability);
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__?.isReady());
    const dimensions = await page.evaluate(async () => {
      const boot = JSON.parse(document.getElementById("goofs-overlay-config").textContent);
      const image = new Image();
      image.src = boot.assets.moon.url;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    });
    assertEqual(dimensions.join("x"), "1x1", "the browser decodes the assigned PNG");
    await click("Configured pads");
    const pads = await screen("live pad shortcut", s => button(s, "Play clip") &&
      s.panelShortcuts?.some(item => item.action === "action.play"));
    const shortcut = pads.panelShortcuts.find(item => item.action === "action.play");
    assertEqual(shortcut.spec, rehearsal.panelShortcuts.find(item => item.action === "action.play")?.spec,
      "the assigned pad keeps its shortcut from rehearsal to live");
    await d.rpc("ui.key", { key: shortcut.spec });
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__.getAudioEvents().some(
      e => e.type === "play" && e.cue === "long" && e.ok && e.code === "played"
    ), null, { timeout: 8000 });
    await page.close();
    await click("Configure");
    await click("long");
    await screen("restore package sound", s => !s.texts.includes("Using celebration"));
    assert((await bytes(pinned)).equals(wave), "running copy stays pinned");
    await click("Moss");
    await click("Save changes");
    const current = async () => (await d.rpc("instances.get", { instanceId: "setup-run" })).controls;
    assert(chosen(await current()), "editing setup leaves the running copy unchanged");
    await d.rpc("instances.stop", { instanceId: "setup-run" });
    await d.rpc("instances.start", { instanceId: "setup-run" });
    assert(chosen(await current()), "resume keeps controls");
    assert((await bytes((await config("setup-run",created.capability)).assets.long)).equals(wave), "resume keeps the imported clip");
    await click("Live");
    await click("Stop live goof");
    await click("Start fresh");
    const prompt = await screen("confirm fresh setup", s => s.confirm?.label === "Start fresh");
    const dialog = prompt.elements.find(e => e.role === "alertdialog");
    const accept = prompt.elements.find(e => e.name === "Start fresh" && e.role === "button" && e.path.startsWith(dialog.path + "/"));
    await d.rpc("ui.click", { target: "path:" + accept.path });
    await screen("fresh copy starts", s => button(s, "Stop live goof"));
    assertEqual((await current()).host, "Moss", "confirmed fresh start applies the revised assignment");
    const fresh = await config("setup-run",created.capability);
    assert(!fresh.assets.long.url.includes("media-"), "fresh start restores bundled clip");
    assertEqual((await fetch(d.ready.url + pinned.url)).status, 404, "old assignment is no longer served");
    await d.rpc("settings.set", { key: "integration.tts.mode", value: "local" });
    await click("Configure");
    const local = await screen("local model availability", s => s.texts.some(t => t.includes("No matching voice installed")));
    assert(button(local,"Install voices"), "missing voice has a settings action");
    assert(!button(local, "Moss") && !button(local, "River"), "uninstalled models are excluded from local voice assignments");
    await d.rpc("settings.set", { key: "integration.tts.mode", value: "managed" });
    await click("Library");
    await click("Open Other Board");
    await click("Choose audio");
    const shared = await screen("shared audio library", s => s.elements.some(e => e.name?.startsWith("celebration · ")));
    assert(!shared.texts.includes("Using celebration"), "different goof starts without imported media");
    await click(shared.elements.find(e => e.role === "button" && e.name.startsWith("celebration · ")).name);
    await screen("assign from library", s => s.texts.includes("Using celebration"));
    await click("Save & rehearse");
    const other = await screen("second rehearsal", s => s.rehearsal?.controls?.win_sound === "win");
    const otherBoot = await config(other.rehearsal.id, key);
    assert((await bytes(otherBoot.assets.win)).equals(wave), "a library recording replaces a single synthesized cue");
    await click("Play clip");
    await screen("host receives the assigned cue", s => s.rehearsal?.changes.includes("Audio cue"));
    await click("More options");
    await click("End rehearsal");
    await click("Library");
    await click("Media");
    const gallery = await screen("library copies", s => button(s, "Rename celebration"));
    assertNoOverflow(gallery, "compact media library");
    await click("Rename celebration");
    await screen("edit name", s => button(s, "Save name"));
    await d.rpc("ui.setInput", { key: "media.name", value: "Fanfare" });
    await click("Save name");
    await screen("renamed copy", s => button(s, "Remove Fanfare"));
    const remove = async name => {
      await click("Remove " + name);
      await click("Remove copy");
    };
    await remove("portrait");
    const protectedRun = await screen("protect pinned image", s => s.toasts.some(t => t.title === "Media library"));
    assert(button(protectedRun, "Remove portrait"), "saved run keeps the image");
    assert((await bytes(fresh.assets.moon)).length > 0, "protected image still served");
    await remove("Fanfare");
    await screen("unpin library copy", s => s.texts.some(t => t.includes("1 of 64 files")));
    assertEqual(readFileSync(custom, "utf8"), "changed after import", "removal leaves original untouched");
    await click("Close media");
    await click("Open Other Board");
    await click("More options");
    await click("End rehearsal");
    await screen("clear pinned rehearsal before editing", s => !s.rehearsal);
    await click("Configure");
    const restored = await screen("bundled assignment restored", s => button(s, "win"));
    assert(!restored.texts.includes("Using Fanfare"), "removed media cannot stay assigned");
    const personal = join(repoRoot, "e2e", "fixtures", "personal-media");
    if (button(restored, "Choose audio")) await click("Choose audio");
    await importPath(join(personal, "note.mp3"));
    await screen("MP3 assigned", s => s.texts.includes("Using note"));
    await click("Close library");
    await click("Choose image");
    await importPath(join(personal, "red.jpg"));
    await screen("JPEG assigned", s => s.texts.includes("Using red"));
    await click("Save changes");
    const converted = await screen("converted assignments", s => s.rehearsal?.controls?.win_sound === "win");
    const normalized = await config(converted.rehearsal.id, key);
    const audio = await bytes(normalized.assets.win);
    const picture = await bytes(normalized.assets.sun);
    assert(audio.toString("ascii", 0, 4) === "RIFF" && audio.toString("ascii", 8, 12) === "WAVE" &&
      audio.readUInt16LE(34) === 16 && audio.length > 10000 && !audio.includes("synthetic-private-title"),
      "MP3 is decoded to PCM without the source title");
    assert(picture.toString("ascii", 1, 4) === "PNG" && picture.readUInt32BE(16) === 32 &&
      picture.readUInt32BE(20) === 24, "JPEG is converted to a 32 × 24 PNG");
  } finally {
    await browser?.close();
    await d.close();
  }
}

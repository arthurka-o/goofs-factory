import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  const item = (s, role, name, scope) => {
    const parent = scope && s.elements.find(e => e.key === scope);
    return s.elements.find(e => e.role === role && e.name === name && !e.disabled &&
      (!scope || (parent && e.path.startsWith(parent.path + "/"))));
  };
  const button = (s, name) => item(s, "button", name);
  const click = async (name, role = "button", scope) => {
    const s = await screen(name, s => item(s, role, name, scope));
    await d.rpc("ui.click", { target: "path:" + item(s, role, name, scope).path });
  };
  const choice = (s, id) => s.elements.find(e => e.key === "setup-choice:" + id)?.description;
  const openChoices = async id => {
    await d.rpc("ui.click", { target: "key:setup-choice:" + id });
    return screen(id + " choices", s => s.elements.some(e => e.role === "listbox" && e.key === "options:" + id));
  };
  const choose = async (id, name) => {
    await openChoices(id);
    await click(name, "option");
    await screen(id + " selected", s => choice(s, id) === name);
  };
  const startImport = async (id, type) => {
    await openChoices(id);
    await click(`Choose my own ${type}…`, "option");
    await screen("import " + type, s => button(s, "Browse files…"));
  };
  const resetDraft = async action => {
    await click("Setup options");
    await click("Reset to defaults", "button", "studio-options-list");
    await click(action, "button", "modal-dialog");
    await screen("defaults prompt closed", s => !s.elements.some(e => e.key === "modal-dialog"));
  };
  const endRehearsal = async () => {
    await click("Rehearsal options");
    await click("End rehearsal");
    await screen("private rehearsal ended", s => !s.rehearsal && button(s, "Restart rehearsal"));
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
    const note = { id: "fixed_command", group: "ready.setting", kind: "text", label: "Private note", default: "backstage" };
    const actions = [{
      id: "play", label: "Play clip", parameters: [{ id: "count", label: "Clips", min: 1, max: 3, default: 1 }],
      bindings: [
        { id: "fixed", command: "!cue" },
        { id: "first", command: "!play", editable: true },
        { id: "second", command: "!PLAY", editable: true, values: { count: 2 } },
        { id: "third", command: "!play", editable: true, values: { count: 3 } },
      ],
    }];
    writeFileSync(join(dir, "controls.ts"), `export const controls = ${JSON.stringify([...defs, note])};
export const actions = ${JSON.stringify(actions)};`);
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
    const keyed = (s, key) => s.elements.find(e => e.key === key);
    const locked = s => keyed(s, "save-setup")?.disabled && keyed(s, "copy-setup")?.disabled;
    const problem = (s, id) => keyed(s, "edit-trigger:" + id)?.description;
    const duplicate = "Choose a different command for each chat trigger.";
    const editTrigger = async id => {
      await d.rpc("ui.click", { target: "key:edit-trigger:" + id });
      const field = (s, suffix) => s.elements.find(e => e.key?.endsWith("." + id + "_" + suffix));
      const editor = await screen(id + " trigger", s => field(s, "command") && button(s, "All settings"));
      return (suffix, value) => d.rpc("ui.setInput", { key: field(editor, suffix).key, value });
    };
    await screen("all duplicate commands marked", s => locked(s) &&
      ["first", "second", "third"].every(id => problem(s, id) === duplicate));
    const first = await editTrigger("first");
    await first("cooldown", "");
    await screen("both field errors visible", s => locked(s) && s.elements.some(e => e.role === "alert" && e.text === duplicate) &&
      s.elements.some(e => e.role === "alert" && e.text?.includes("whole number")));
    await first("command", "!once");
    await click("All settings");
    await screen("two duplicates and a separate invalid cooldown", s => locked(s) &&
      problem(s, "first")?.includes("whole number") && problem(s, "second") === duplicate && problem(s, "third") === duplicate);
    const secondTrigger = await editTrigger("second");
    await secondTrigger("command", "!twice");
    await click("All settings");
    await screen("only the cooldown still blocks saving and copying", s => locked(s) &&
      problem(s, "first")?.includes("whole number") && !problem(s, "second") && !problem(s, "third"));
    await click("Setup options");
    const options = await screen("invalid draft options", s => keyed(s, "studio-options-list"));
    assert(!button(options, "Copy viewer instructions"), "the options menu cannot copy an invalid draft");
    await d.rpc("ui.key", { key: "Escape" });
    await screen("options closed", s => !keyed(s, "studio-options-list"));
    const repair = await editTrigger("first");
    await repair("cooldown", "5");
    await click("All settings");
    const ready = await screen("first setup", s => button(s, "Save & rehearse") && button(s, "Skip for now"));
    assert(button(ready, "Copy instructions") && ready.texts.some(t =>
      ["!cue", "!once", "!twice", "!play"].every(command => t.includes("type " + command + " "))),
      "the repaired draft advertises all three commands alongside the fixed one");
    assertNoOverflow(ready, "Ready settings");
    assert(choice(ready, "cue") === "chime" && choice(ready, "portrait") === "sun" && choice(ready, "host") === "Moss",
      "first setup shows bundled defaults");
    await d.rpc("ui.click", { target: "key:edit-trigger:fixed" });
    await screen("fixed commands have a Studio switch", s => keyed(s, "enable-trigger:fixed"));
    await d.rpc("ui.click", { target: "key:enable-trigger:fixed" });
    await screen("fixed command omitted while off", s => s.texts.some(t => t.includes("type !once ") && !t.includes("!cue")));
    await d.rpc("ui.click", { target: "key:enable-trigger:fixed" });
    await click("All settings");
    const sound = await openChoices("cue");
    assertEqual(sound.elements.filter(e => e.role === "option").map(e => e.name),
      ["chime", "long", "Choose my own audio…"], "audio excludes images and absent assets");
    await click("long", "option");
    await screen("sound selected", s => choice(s, "cue") === "long");
    await click("Preview sound");
    const image = await openChoices("portrait");
    assertEqual(image.elements.filter(e => e.role === "option").map(e => e.name),
      ["sun", "moon", "Choose my own image…"], "image excludes audio assets");
    await click("moon", "option");
    await screen("image selected", s => choice(s, "portrait") === "moon");
    await choose("host", "River");
    await click("Repeat", "switch");
    await screen("repeat enabled", s => s.texts.includes("On"));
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
    await startImport("cue", "audio");
    await importPath(portrait);
    await screen("reject image as audio", s => s.toasts.some(t => t.title === "Media not assigned"));
    await d.rpc("ui.key", { key: "Escape" });
    await importPath(custom);
    await d.rpc("ui.click", { target: "key:setup-audition:cue" });
    const imported = await screen("audio assigned", s => choice(s, "cue") === "celebration");
    assertNoOverflow(imported, "local media");
    await click("Close");
    await startImport("portrait", "image");
    await importPath(portrait);
    await screen("portrait assigned", s => choice(s, "portrait") === "portrait");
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
    const rules = rehearsal.rehearsal.controls;
    assert(rules.first_command === "!once" && rules.first_cooldown === 5 && rules.second_command === "!twice" &&
      rules.third_command === "!play" && rules.fixed_command === "backstage", "repairing one rule preserves the other edits and private setting");
    const checkInstructions = async mode => {
      await click(mode + " options");
      const menu = await screen(mode + " viewer instructions", s => button(s, "Copy viewer instructions")?.description);
      const text = button(menu, "Copy viewer instructions").description;
      assert(text.includes("type !cue ") && !text.includes("backstage"), mode + " uses the fixed command, not the private setting");
      await d.rpc("ui.key", { key: "Escape" });
      await screen(mode + " options closed", s => !keyed(s, "studio-options-list"));
    };
    await checkInstructions("Rehearsal");
    const privateBoot = await config(rehearsal.rehearsal.id, key);
    assertEqual(privateBoot.audioEnabled, false, "private pads rehearse silently");
    assert((await bytes(privateBoot.assets.long)).equals(wave), "rehearsal uses copied sound");
    assert((await bytes(privateBoot.assets.moon)).subarray(1,4).toString() === "PNG", "rehearsal uses copied image");
    assert(!JSON.stringify(privateBoot).includes("celebration"), "file names stay private");
    assert(!rehearsal.elements.some(e => e.key?.startsWith("setup-choice:")), "assignments stay in Configure");
    await click("Play clip");
    await screen("rehearsal triggers the assigned cue", s => s.texts.includes("assigned-long"));
    await click("Rehearsal options");
    await click("Reset rehearsal");
    await click("Reset rehearsal", "button", "confirm-dialog");
    await screen("reset preserves setup", s => chosen(s.rehearsal?.controls) && s.texts.includes("idle"));
    await endRehearsal();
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
    await checkInstructions("Live");
    const shortcut = pads.panelShortcuts.find(item => item.action === "action.play");
    assertEqual(shortcut.spec, rehearsal.panelShortcuts.find(item => item.action === "action.play")?.spec,
      "the assigned pad keeps its shortcut from rehearsal to live");
    await d.rpc("ui.key", { key: shortcut.spec });
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__.getAudioEvents().some(
      e => e.type === "play" && e.cue === "long" && e.ok && e.code === "played"
    ), null, { timeout: 8000 });
    await page.close();
    const assigned = s => choice(s, "cue") === "celebration" && choice(s, "portrait") === "portrait" &&
      choice(s, "host") === "River" && s.texts.includes("On");
    await click("Configure");
    await screen("edit assigned settings", s => button(s, "Save changes") && assigned(s));
    await resetDraft("Cancel");
    await screen("cancelling the prompt preserves the draft", assigned);
    await resetDraft("Reset to defaults");
    await screen("reset changes the draft", s => choice(s, "cue") === "chime" && choice(s, "portrait") === "sun" &&
      choice(s, "host") === "Moss" && s.texts.includes("Off"));
    await click("Cancel");
    await screen("cancel returns to live controls", s => button(s, "Play clip") && s.focus.instanceId === "setup-run");
    await click("Configure");
    await screen("discarded reset leaves saved choices intact", assigned);
    await choose("cue", "long");
    assert((await bytes(pinned)).equals(wave), "running copy stays pinned");
    await choose("host", "Moss");
    await click("Save changes");
    await screen("save returns to live controls", s => button(s, "Play clip") && s.focus.instanceId === "setup-run");
    const current = async () => (await d.rpc("instances.get", { instanceId: "setup-run" })).controls;
    assert(chosen(await current()), "editing setup leaves the running copy unchanged");
    await d.rpc("instances.stop", { instanceId: "setup-run" });
    await d.rpc("instances.start", { instanceId: "setup-run" });
    assert(chosen(await current()), "resume keeps controls");
    assert((await bytes((await config("setup-run",created.capability)).assets.long)).equals(wave), "resume keeps the imported clip");
    await screen("resumed live controls", s => s.focus.instanceId === "setup-run" && button(s, "Stop live goof") && button(s, "Play clip"));
    await click("Stop live goof");
    await screen("resume the panel without its Twitch commands", s => s.texts.includes("Resume Configured pads?") &&
      s.texts.includes("Twitch needs access") && button(s, "Resume with manual controls"));
    await d.rpc("ui.key", { key: "Escape" });
    await click("Start fresh");
    await screen("confirm fresh setup", s => s.confirm?.label === "Start fresh" && s.confirm.body.includes("Configured pads") &&
      s.confirm.body.includes("latest defaults from Configure, including media and voice assignments"));
    const target = { instanceId: "setup-run" };
    await d.rpc("instances.start", target);
    await d.rpc("instances.event", { ...target, event: { type: "custom", name: "phase", payload: { phase: "new progress" } } });
    const updated = await d.rpc("instances.stop", target);
    assertEqual(updated.state.phase, "new progress", "a newer saved run exists while the reset prompt is open");
    await click("Start fresh", "button", "confirm-dialog");
    const stillSaved = await screen("stale confirmation settled", s => !s.confirm && !s.pending.some(key => key.startsWith("start:")));
    assert(stillSaved.toasts.some(t => t.detail.includes("selected instance changed")) &&
      stillSaved.instances.some(i => i.id === target.instanceId && i.status === "stopped" && i.state.phase === "new progress"),
      "an old confirmation cannot erase progress from a newer run");
    await d.rpc("ui.key", { key: "Escape" });
    const db = new DatabaseSync(join(d.profile, "goofs.db"));
    try {
      const readSaved = db.prepare(`SELECT i.status, i.state_json, i.state_fingerprint, d.revision, d.state_json AS progress,
        (SELECT value FROM settings WHERE key='instance.boot.setup-run') AS boot,
        (SELECT value FROM settings WHERE key='goof.instance-contract.setup-run') AS pin
        FROM instances i JOIN durable_state d ON d.instance_id=i.id WHERE i.id='setup-run'`);
      const before = readSaved.get();
      assert(before?.pin && before.boot && before.status === "stopped", "a stopped run has its own boot and contract");
      db.exec(`CREATE TRIGGER reject_test_contract BEFORE UPDATE ON settings
        WHEN NEW.key = 'goof.instance-contract.setup-run' BEGIN SELECT RAISE(ABORT, 'fixture rejected pin'); END`);
      await click("Start fresh");
      await click("Start fresh", "button", "confirm-dialog");
      await screen("a contract write failed", s => !s.confirm && !s.pending.some(key => key.startsWith("start:")) &&
        s.toasts.some(t => t.level === "error"));
      const actual = await d.rpc("instances.get", target);
      assert(actual.status === "stopped" && actual.state.phase === "new progress" &&
        JSON.stringify(readSaved.get()) === JSON.stringify(before),
        "a failed pin preserves the stopped run, progress, revision, assignments and contract");
      assert((await bytes(pinned)).equals(wave), "the previous clip remains available after a failed reset");
    } finally {
      db.exec("DROP TRIGGER IF EXISTS reject_test_contract");
      db.close();
    }
    await d.rpc("ui.key", { key: "Escape" });
    await click("Start fresh");
    await click("Start fresh", "button", "confirm-dialog");
    await screen("fresh copy starts", s => button(s, "Stop live goof") && button(s, "Play clip"));
    assertEqual((await current()).host, "Moss", "confirmed fresh start applies the revised assignment");
    const fresh = await config("setup-run",created.capability);
    assert(!fresh.assets.long.url.includes("media-"), "fresh start restores bundled clip");
    assertEqual((await fetch(d.ready.url + pinned.url)).status, 404, "old assignment is no longer served");
    await d.rpc("settings.set", { key: "integration.tts.mode", value: "local" });
    await d.rpc("ui.key", { key: "Escape" });
    await click("Configure");
    const local = await screen("local model availability", s => s.texts.some(t => t.includes("No matching voice installed")));
    assert(button(local,"Install voices"), "missing voice has a settings action");
    assert(!local.elements.some(e => e.key === "setup-choice:host"), "uninstalled models are excluded from local voice assignments");
    await d.rpc("settings.set", { key: "integration.tts.mode", value: "managed" });
    await click("Library");
    await click("Open Other Board");
    const otherReady = await screen("first setup for Other Board", s => button(s, "Save & rehearse") && choice(s, "win_sound") === "win");
    assert(!otherReady.texts.includes("celebration"), "different goof starts without imported media");
    const shared = await openChoices("win_sound");
    const recording = shared.elements.find(e => e.role === "option" && e.name?.startsWith("celebration · "));
    assert(recording, "the imported recording is available across goofs");
    await click(recording.name, "option");
    await screen("assign from library", s => choice(s, "win_sound") === "celebration");
    await click("Save & rehearse");
    const other = await screen("second rehearsal", s => s.rehearsal?.controls?.win_sound === "win");
    const otherBoot = await config(other.rehearsal.id, key);
    assert((await bytes(otherBoot.assets.win)).equals(wave), "a library recording replaces a single synthesized cue");
    await click("Play clip");
    await screen("host receives the assigned cue", s => s.rehearsal?.changes.includes("Audio cue"));
    await endRehearsal();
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
      await click("Remove copy", "button", "confirm-dialog");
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
    await screen("reopen configured goof", s => s.rehearsal?.goofId === "other-board" && button(s, "Play clip"));
    await endRehearsal();
    await click("Configure");
    const restored = await screen("bundled assignment restored", s => button(s, "Save changes") && choice(s, "win_sound") === "win");
    assert(!restored.texts.includes("Fanfare"), "removed media cannot stay assigned");
    const personal = join(repoRoot, "e2e", "fixtures", "personal-media");
    await startImport("win_sound", "audio");
    await importPath(join(personal, "note.mp3"));
    await d.rpc("ui.click", { target: "key:setup-audition:win_sound" });
    await screen("MP3 assigned", s => choice(s, "win_sound") === "note");
    await click("Close");
    await startImport("portrait", "image");
    await importPath(join(personal, "red.jpg"));
    await screen("JPEG assigned", s => choice(s, "portrait") === "red");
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
    await click("Configure");
    await screen("edit converted media", s => choice(s, "win_sound") === "note" && choice(s, "portrait") === "red");
    await resetDraft("Reset to defaults");
    await screen("defaults ready to save", s => choice(s, "win_sound") === "win" && choice(s, "portrait") === "sun");
    await click("Save changes");
    const reset = await screen("saved reset starts a new rehearsal", s =>
      s.rehearsal?.goofId === "other-board" && s.rehearsal.id !== converted.rehearsal.id && button(s, "Play clip"));
    const defaults = await config(reset.rehearsal.id, key);
    assert(!defaults.assets.win.url.includes("media-") && !defaults.assets.sun.url.includes("media-"),
      "saving the reset restores both bundled assets");
  } finally {
    await browser?.close();
    await d.close();
  }
}

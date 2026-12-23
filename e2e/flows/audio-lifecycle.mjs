import { zipMap } from "../lib/zip.mjs";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser } from "../lib/browser.mjs";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, waitFor } from "../lib/util.mjs";

async function openOverlay(browser, url) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push("console: " + message.text());
  });
  const response = await page.goto(url, { waitUntil: "load" });
  assertEqual(response.status(), 200, "audio overlay page loads");
  await page.waitForFunction(() => window.__GOOFS_OVERLAY__ && window.__GOOFS_OVERLAY__.isReady(), null, { timeout: 15000 });
  return { page, errors };
}

async function eventsOf(page) {
  return await page.evaluate(() => window.__GOOFS_OVERLAY__.getAudioEvents());
}

async function stateOf(page) {
  return await page.evaluate(() => window.__GOOFS_OVERLAY__.getAudioState());
}

async function setPhase(desktop, instanceId, phase) {
  await desktop.rpc("instances.event", {
    instanceId,
    event: { type: "custom", name: "phase", payload: { phase } },
  });
}

function countPlay(events, cue, ok, code) {
  return events.filter((event) =>
    event.type === "play" &&
    event.cue === cue &&
    event.ok === ok &&
    (code === undefined || event.code === code)
  ).length;
}

export default async function run() {
  const desktop = await startDesktop();
  let browser = null;
  try {
    const dest = join(desktop.profile, "workspace", "goofs", "audio-matrix");
    mkdirSync(dest, { recursive: true });
    cpSync(join(repoRoot, "e2e", "fixtures", "audio-matrix"), dest, { recursive: true });
    const recipePath = join(dest, "sounds.json");
    const layer = { kind: "chime", durationMs: 200 };
    const cue = { id: "win", layers: [layer] };
    for (const [invalid, label] of [
      [[{ ...cue, id: "chime" }], "recorded asset collision"],
      [[cue, cue], "duplicate names"],
      [[{ ...cue, layers: [{ ...layer, atMs: 2801 }] }], "end time"],
      [[{ ...cue, layers: [{ ...layer, gain: 1.1 }] }], "excess gain"],
      [[{ ...cue, layers: [{ ...layer, path: "other.wav" }] }], "unknown fields"],
      [[{ ...cue, layers: Array(9).fill({ ...layer, durationMs: 3000 }) }], "render budget"],
    ]) {
      writeFileSync(recipePath, JSON.stringify(invalid));
      const result = await desktop.rpc("goofs.validate", { goofId: "audio-matrix" });
      assert(!result.ok && result.report.checks.errors.some(e => e.includes("invalid_sound")),
        "reject " + label + ": " + JSON.stringify(result.report.checks.errors));
    }
    const sounds = [
      { id: "win", layers: [
        { kind: "whoosh", durationMs: 160 },
        { kind: "impact", atMs: 145, durationMs: 180 },
        { ...layer, hz: 523, atMs: 155 }, { ...layer, hz: 784, atMs: 245 },
      ] },
      ...[11, 12, 11].map((seed, index) => ({
        id: "error" + index, seed, layers: [{ kind: "glitch", durationMs: 156 }],
      })),
    ];
    writeFileSync(recipePath, JSON.stringify(sounds));
    const exported = await desktop.rpc("goofs.export", { goofId: "audio-matrix" });
    const files = zipMap(Buffer.from(exported.bytesBase64, "base64"));
    assertEqual(JSON.parse(files.get("sounds.json")), sounds, "sharing preserves recipes");
    assert(!files.has("assets/win.wav"), "synthesized bytes stay out of packages");
    const staged = await desktop.rpc("goofs.import", { bytesBase64: exported.bytesBase64 });
    assert(staged.ok, "the exported recipes pass import checks");
    const validation = await desktop.rpc("goofs.validate", { goofId: "audio-matrix" });
    assert(validation.ok === true, "the audio-matrix fixture validates: " + JSON.stringify(validation.report?.diagnostics ?? []));
    const created = await desktop.rpc("instances.create", { goofId: "audio-matrix", id: "matrix" });
    await desktop.rpc("instances.start", { instanceId: "matrix" });
    browser = await launchBrowser();
    const { page, errors } = await openOverlay(browser, desktop.ready.url + "/obs/matrix?key=" + created.capability);

    const config = await page.evaluate(() => {
      const raw = JSON.parse(document.getElementById("goofs-overlay-config").textContent);
      return {
        audioEnabled: raw.audioEnabled,
        audioCues: raw.audioCues,
        assets: Object.keys(raw.assets || {}),
        variants: ["error0", "error1", "error2"].map(id => raw.assets[id].sha256),
        win: raw.assets.win.url,
      };
    });
    assert(config.audioEnabled === true, "the audio-matrix overlay enables the audio bridge");
    assert(config.audioCues.includes("chime") && config.audioCues.includes("long") && config.audioCues.includes("nofile"), "the overlay allowlist includes literal cues");
    assert(config.assets.includes("chime") && config.assets.includes("long") && !config.assets.includes("nofile"), "only played assets are staged");

    const [a, b, c] = config.variants;
    assert(a && a === c && a !== b, "a seed can reproduce a sound or vary it");
    const wav = Buffer.from(await (await fetch(desktop.ready.url + config.win)).arrayBuffer());
    let peak = 0;
    for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
    assert(peak > 1000 && peak <= 16384, "audible mix has headroom");
    await setPhase(desktop, "matrix", "allow");
    const allowEvent = await waitFor(async () => {
      const events = await eventsOf(page);
      return countPlay(events, "chime", true, "played") >= 1 ? events : null;
    }, { timeout: 8000, label: "allowlisted cue to play" });
    assert(allowEvent.some((event) => event.type === "play" && event.cue === "chime" && event.ok === true && event.code === "played"), "an allowlisted cue plays");

    await setPhase(desktop, "matrix", "deny");
    const denied = await waitFor(async () => {
      const events = await eventsOf(page);
      return countPlay(events, "missing", false, "denied") >= 1 ? events : null;
    }, { timeout: 8000, label: "unlisted cue to be denied" });
    assert(denied.some((event) => event.type === "play" && event.ok === false && event.code === "denied" && event.cue === "missing"), "a cue outside the allowlist is denied");

    await setPhase(desktop, "matrix", "missing");
    const missing = await waitFor(async () => {
      const events = await eventsOf(page);
      return countPlay(events, "nofile", false, "not_found") >= 1 ? events : null;
    }, { timeout: 8000, label: "allowlisted cue without bytes to report not_found" });
    assert(missing.some((event) => event.type === "play" && event.cue === "nofile" && event.ok === false && event.code === "not_found"), "an allowlisted cue with no asset reports not_found");

    await setPhase(desktop, "matrix", "fade");
    await waitFor(async () => countPlay(await eventsOf(page), "chime", true, "played") >= 2, { timeout: 8000, label: "faded cue to play" });
    const afterShort = await waitFor(async () => {
      const state = await stateOf(page);
      return state.voiceCount === 0 ? state : null;
    }, { timeout: 8000, label: "the short cue to end without leaking a voice" });
    assertEqual(afterShort.voiceCount, 0, "a completed one-shot cue leaves no voice behind");

    await setPhase(desktop, "matrix", "stopall");
    await waitFor(async () => {
      const events = await eventsOf(page);
      return events.some((event) => event.type === "stop") ? true : false;
    }, { timeout: 5000, label: "stop all event" });

    await setPhase(desktop, "matrix", "loop");
    const looped = await waitFor(async () => {
      const events = await eventsOf(page);
      const state = await stateOf(page);
      return countPlay(events, "long", true, "played") >= 4 && state.voiceCount === 4 ? { events, state } : null;
    }, { timeout: 10000, label: "four looping voices" });
    assert(looped.state.voices.every((voice) => voice.cue === "long" && voice.loop === true), "looping plays keep their loop flag");
    assertEqual(countPlay(looped.events, "long", true, "played"), 4, "four loop plays succeed up to the voice limit");

    await setPhase(desktop, "matrix", "overflow");
    const overflow = await waitFor(async () => {
      const events = await eventsOf(page);
      return countPlay(events, "long", false, "rate_limited") >= 1 ? events : null;
    }, { timeout: 8000, label: "the fifth voice to be rate limited" });
    assert(overflow.some((event) => event.type === "play" && event.cue === "long" && event.ok === false && event.code === "rate_limited"), "a play over the voice limit is rate limited");
    assertEqual((await stateOf(page)).voiceCount, 4, "a rejected play does not add a voice");

    await setPhase(desktop, "matrix", "stop");
    await waitFor(async () => {
      const events = await eventsOf(page);
      const state = await stateOf(page);
      return events.some((event) => event.type === "stop" && event.cue === "long") && state.voiceCount === 0 ? state : null;
    }, { timeout: 8000, label: "stop to clear looping voices" });
    assertEqual((await stateOf(page)).voiceCount, 0, "stopping a cue releases every voice");

    await setPhase(desktop, "matrix", "one");
    const playing = await waitFor(async () => {
      const state = await stateOf(page);
      const events = await eventsOf(page);
      return state.voiceCount === 1 && countPlay(events, "long", true, "played") >= 5 ? state : null;
    }, { timeout: 8000, label: "one looping voice before dispose" });
    assertEqual(playing.voiceCount, 1, "one looping cue holds one voice");
    const disposed = await page.evaluate(() => {
      window.__GOOFS_OVERLAY__.dispose();
      return {
        phase: window.__GOOFS_OVERLAY__.phase,
        ready: window.__GOOFS_OVERLAY__.isReady(),
        state: window.__GOOFS_OVERLAY__.getAudioState(),
      };
    });
    assertEqual(disposed.phase, "disposed", "dispose marks the overlay shell disposed");
    assertEqual(disposed.state.voiceCount, 0, "dispose stops every active voice");
    assertEqual(disposed.state.voices.length, 0, "dispose leaves no leaked voices");
    assert(errors.length === 0, "the audio-matrix overlay produced no page or console errors: " + errors.join("; "));
    const url = page.url();
    await page.close();

    // The lifecycle sequence above uses the full per-second start budget.
    await setPhase(desktop, "matrix", "assigned-win");
    const synth = await openOverlay(browser, url);
    await waitFor(async () => countPlay(await eventsOf(synth.page), "win", true, "played") === 1,
      { timeout: 8000, label: "synthesized cue plays through the overlay" });
    assert(!synth.errors.length, "the rendered cue decodes without overlay errors");
    await synth.page.close();
  } finally {
    if (browser) await browser.close();
    await desktop.close();
  }
}

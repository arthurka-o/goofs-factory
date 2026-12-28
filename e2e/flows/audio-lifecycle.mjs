import { zipMap } from "../lib/zip.mjs";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser } from "../lib/browser.mjs";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, tempDir, waitFor } from "../lib/util.mjs";

async function openOverlay(browser, url) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push("console: " + message.text());
  });
  const response = await page.goto(url, { waitUntil: "load" }).catch(() => null);
  assertEqual(response?.status(), 200, "audio overlay page loads");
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

async function openTicketOverlay(browser, desktop, url) {
  await setPhase(desktop, "matrix", "idle");
  const { page } = await openOverlay(browser, url);
  const assetPath = await page.evaluate(() => {
    const config = JSON.parse(document.getElementById("goofs-overlay-config").textContent);
    return new URL(config.assets.long.url, location.href).pathname;
  });
  const responses = [];
  page.on("response", response => {
    if (new URL(response.url()).pathname === assetPath) responses.push(response.status());
  });
  return { page, assetPath, responses };
}

async function checkPendingLimit(browser, desktop, url, expire) {
  const { page, assetPath, responses } = await openTicketOverlay(browser, desktop, url);
  // Exercise the media element fallback, which registers a stoppable voice before play() settles.
  await page.evaluate(() => { window.AudioContext = window.webkitAudioContext = undefined; });
  const release = Promise.withResolvers();
  const renewals = [];
  await page.route(u => u.pathname === "/obs/matrix", async route => {
    const request = route.request();
    renewals.push(request.resourceType() === "fetch" && request.url() === url);
    await release.promise;
    await route.continue();
  });
  expire();
  try {
    await setPhase(desktop, "matrix", "one");
    await waitFor(() => renewals.length, { timeout: 4000, label: "held audio renewal" });
    await setPhase(desktop, "matrix", "stop");
    await waitFor(async () => (await eventsOf(page)).some(e => e.type === "stop" && e.cue === "long"),
      { timeout: 4000, label: "release a pending slot before retry" });
    for (let i = 1; i <= 4; i++) {
      await setPhase(desktop, "matrix", "one");
      await waitFor(() => responses.length === i + 1, { timeout: 4000, label: "queue pending voice " + i });
    }
    assertEqual(responses, [403, 403, 403, 403, 403], "all replacements wait on the expired ticket");
    assertEqual(await stateOf(page), { voiceCount: 0, voices: [] }, "pending plays are not active voices");
    await setPhase(desktop, "matrix", "overflow");
    await waitFor(async () => responses.length > 5 || countPlay(await eventsOf(page), "long", false, "rate_limited"),
      { timeout: 4000, label: "fifth simultaneous voice decision" });
    assertEqual(countPlay(await eventsOf(page), "long", false, "rate_limited"), 1,
      "the fifth pending voice is rate limited before fetching");
  } finally {
    release.resolve();
  }
  await waitFor(async () => {
    const events = await eventsOf(page);
    return countPlay(events, "long", true, "played") === 4 && countPlay(events, "long", false, "blocked") === 1;
  }, { timeout: 8000, label: "four replacements play and the cancelled start stays blocked" });
  assertEqual(renewals, [true], "all pending voices share one authenticated shell fetch");
  assertEqual(responses.slice(5), [200, 200, 200, 200, 200], "only admitted plays retry");
  assertEqual((await stateOf(page)).voiceCount, 4, "only the four replacement loops are active");

  await setPhase(desktop, "matrix", "stopall");
  await waitFor(async () => (await stateOf(page)).voiceCount === 0, { label: "release all active voices" });
  await page.route(u => u.pathname === assetPath, route => route.fulfill({
    contentType: "audio/wav", body: "invalid audio",
  }), { times: 1 });
  await setPhase(desktop, "matrix", "one");
  await waitFor(async () => countPlay(await eventsOf(page), "long", false, "unsupported") === 1,
    { timeout: 5000, label: "invalid audio rejected" });
  assertEqual((await stateOf(page)).voiceCount, 0, "a failed start releases its voice");
  await page.close();
}

async function checkPendingStops(browser, desktop, url, expire) {
  const { page, responses } = await openTicketOverlay(browser, desktop, url);
  for (const [index, action] of ["stop", "stopall", "dispose"].entries()) {
    const release = Promise.withResolvers();
    let held = false;
    await page.route(u => u.pathname === "/obs/matrix", async route => {
      held = true;
      await release.promise;
      await route.continue();
    }, { times: 1 });
    expire();
    try {
      await setPhase(desktop, "matrix", "one");
      await waitFor(() => held, { timeout: 5000, label: action + " during ticket renewal" });
      if (action === "dispose") {
        await page.evaluate(() => window.__GOOFS_OVERLAY__.dispose());
      } else {
        await setPhase(desktop, "matrix", action);
        const cue = action === "stop" ? "long" : "";
        await waitFor(async () => (await eventsOf(page)).some(e => e.type === "stop" && e.cue === cue),
          { timeout: 4000, label: action + " acknowledged before renewal" });
      }
    } finally {
      release.resolve();
    }
    const result = await waitFor(async () => (await eventsOf(page)).filter(e => e.type === "play" && e.cue === "long")[index],
      { timeout: 8000, label: action + " pending play settles" });
    assertEqual(responses.splice(0), [403, 200], action + " spans real ticket expiry and a successful retry");
    assertEqual((await stateOf(page)).voiceCount, 0, action + " prevents a late looping voice");
    assert(!result.ok && result.code === "blocked", action + " reports the cancelled play");
  }
  await page.close();
}

async function checkTicketScope(browser, desktop, url, expire) {
  const { page, responses } = await openTicketOverlay(browser, desktop, url);
  const base = desktop.ready.url;
  const asset = await page.evaluate(() => JSON.parse(document.getElementById("goofs-overlay-config").textContent).assets.long.url);
  await desktop.rpc("instances.create", { goofId: "audio-matrix", id: "sibling" });
  await desktop.rpc("instances.start", { instanceId: "sibling" });
  assertEqual((await fetch(base + asset)).status, 200, "the current ticket can fetch its own cue");
  assertEqual((await fetch(base + asset.replace("/matrix/", "/sibling/"))).status, 403, "the ticket is scoped to one instance");

  const renewals = [];
  page.on("response", r => {
    if (r.url() === url && r.request().resourceType() === "fetch") renewals.push(r.status());
  });
  // Supply an otherwise genuine renewal page for a changed cue.
  await page.route(u => u.pathname === "/obs/matrix", async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/(<script [^>]*id="goofs-overlay-config"[^>]*>)(.*?)<\/script>/s,
      (_, tag, json) => {
        const config = JSON.parse(json);
        config.assets.long.bytes++;
        return tag + JSON.stringify(config) + "</script>";
      });
    await route.fulfill({ response, body });
  }, { times: 1 });
  expire();
  for (const [index, reason] of ["changed cue", "revoked access"].entries()) {
    if (index) await desktop.rpc("overlay.rotate", { instanceId: "matrix" });
    await setPhase(desktop, "matrix", "one");
    await waitFor(async () => countPlay(await eventsOf(page), "long", false, "not_found") === index + 1,
      { timeout: 8000, label: reason + " refuses renewal" });
    assertEqual(responses.splice(0), [403], reason + " never retries with a new ticket");
    assertEqual((await stateOf(page)).voiceCount, 0, reason + " starts no sound");
  }
  assertEqual(renewals, [200, 403], "renewal needs matching content and the original instance access");
  await page.close();
}

export default async function run() {
  const profile = tempDir("goofs-e2e-audio-");
  const clock = join(profile, "asset-clock");
  const desktop = await startDesktop({ profile, env: { GOOFS_TEST_OVERLAY_CLOCK: clock } });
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
    assertEqual(errors.length, 0, "the audio-matrix overlay produced no page or console errors");
    const url = page.url();
    await page.close();

    // The lifecycle sequence above uses the full per-second start budget.
    await setPhase(desktop, "matrix", "assigned-win");
    const synth = await openOverlay(browser, url);
    await waitFor(async () => countPlay(await eventsOf(synth.page), "win", true, "played") === 1,
      { timeout: 8000, label: "synthesized cue plays through the overlay" });
    assert(!synth.errors.length, "the rendered cue decodes without overlay errors");
    await synth.page.close();
    let minutes = 0;
    const expire = () => writeFileSync(clock, String(minutes += 7));
    await checkPendingLimit(browser, desktop, url, expire);
    await checkPendingStops(browser, desktop, url.replace("127.0.0.1", "localhost"), expire);
    await checkTicketScope(browser, desktop, url, expire);
  } finally {
    if (browser) await browser.close();
    await desktop.close();
  }
}

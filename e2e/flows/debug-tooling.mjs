import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { redactEnv, redactText, redactValue } from "../../scripts/debug/redact.mjs";
import { copyProfile } from "../../scripts/debug/desktop.mjs";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, freePort, sha256Hex, tempDir } from "../lib/util.mjs";

function runDebug(args, options = {}) {
  return spawnSync(process.execPath, [join(repoRoot, "scripts", "debug.mjs"), ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: options.timeout ?? 150000,
    input: options.input,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    maxBuffer: 10 * 1024 * 1024,
  });
}

function treeOf(dir) {
  const out = [];
  const walk = (current) => {
    if (!existsSync(current)) return;
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const stat = statSync(path);
      const rel = path.slice(dir.length + 1);
      if (stat.isDirectory()) {
        out.push("d:" + rel);
        walk(path);
      } else {
        out.push("f:" + rel + ":" + stat.size + ":" + readFileSync(path).toString("base64").slice(0, 64));
      }
    }
  };
  walk(dir);
  return out.join("\n");
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(label + " did not print JSON: " + error.message + "\n" + text.slice(0, 800));
  }
}

async function caseStatusRedaction() {
  const profile = tempDir("goofs-debug-status-");
  try {
    const capability = "a".repeat(48);
    const installCapability = "b".repeat(48);
    const ticketSecret = "c".repeat(48);
    const port = await freePort();
    writeFileSync(join(profile, "service.json"), JSON.stringify({
      version: 1,
      port,
      install_capability: installCapability,
      ticket_secret: ticketSecret,
      instances: { "live-shaped": capability },
      re_pair_required: false,
      updated_at: 1797000000000,
    }));
    const result = runDebug(["status", "--profile", profile], { timeout: 30000 });
    assert(result.status === 0, "debug status exits cleanly on a live-shaped profile: " + result.stderr);
    const output = result.stdout + result.stderr;
    assert(!output.includes(capability), "debug status never prints an instance capability");
    assert(!output.includes(installCapability), "debug status never prints the install capability");
    assert(!output.includes(ticketSecret), "debug status never prints the ticket secret");
    const report = parseJson(result.stdout, "debug status");
    assert(report.profile === profile && report.port === port, "debug status reports the profile and port");
    assert(report.instances.includes("live-shaped") && report.instanceCount === 1, "debug status lists instance ids");
    assert(report.health.reachable === false, "debug status reports an unreachable service without failing");
    assert(report.installCapabilityPresent === true && report.ticketSecretPresent === true, "debug status reports key presence without printing values");
    assert(typeof report.logPath === "string" && report.logPath.length > 0, "debug status reports the launch log path");
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

async function caseRpc() {
  const ping = runDebug(["rpc", "ping", "--profile", "new"]);
  assert(ping.status === 0, "debug rpc ping exits 0: " + ping.stderr);
  const pong = parseJson(ping.stdout, "debug rpc ping");
  assert(pong.pong === true && typeof pong.version === "string" && typeof pong.pid === "number", "debug rpc ping returns the test RPC payload");

  const missing = runDebug(["rpc", "no.such.method", "--profile", "new"]);
  assert(missing.status !== 0, "debug rpc exits nonzero on an unknown method");
  const failure = parseJson(missing.stderr, "debug rpc error");
  assert(failure.ok === false && failure.error.tag === "not_implemented" && failure.error.message.includes("no.such.method"), "debug rpc reports a structured error with its tag");

  const batch = runDebug(["rpc", "--profile", "new"], {
    input: JSON.stringify({ method: "ping" }) + "\n" + JSON.stringify({ method: "service.status" }) + "\n",
  });
  assert(batch.status === 0, "debug rpc reads JSON lines from stdin: " + batch.stderr);
  const lines = batch.stdout.trim().split("\n").map((line) => parseJson(line, "debug rpc batch"));
  assert(lines.length === 2 && lines[0].method === "ping" && lines[0].ok === true && lines[1].method === "service.status" && lines[1].value.status === "running", "debug rpc runs every stdin request in order");
}

async function caseUiScenarios() {
  const palette = runDebug(["ui", "--script", "ui-palette-settings", "--keep"]);
  assert(palette.status === 0, "debug ui runs the palette scenario: " + palette.stderr);
  const paletteReport = parseJson(palette.stdout, "debug ui palette");
  assert(paletteReport.ok === true && paletteReport.reads.screen === "Settings" && paletteReport.reads.settingsPage === "General", "debug ui palette scenario opens Settings: General");
  const keptMatch = palette.stderr.match(/kept profile: (.+)/);
  assert(keptMatch, "debug ui --keep reports the kept profile path");
  const keptProfile = keptMatch[1].trim();
  try {
    assert(existsSync(join(keptProfile, "service.json")), "debug ui --keep keeps the temp profile on disk");
  } finally {
    rmSync(keptProfile, { recursive: true, force: true });
  }

  const importError = runDebug(["ui", "--script", "ui-import-error"]);
  assert(importError.status === 0, "debug ui runs the import error scenario: " + importError.stderr);
  const importReport = parseJson(importError.stdout, "debug ui import");
  assert(importReport.reads.toast.title === "The package could not be read" && importReport.reads.toast.detail.length > 0, "debug ui import scenario reports the error toast");

  const selectors = runDebug(["ui", "--script", "ui-selectors"]);
  assert(selectors.status === 0, "debug ui runs the selector scenario: " + selectors.stderr);
  const selectorReport = parseJson(selectors.stdout, "debug ui selectors");
  assert(selectorReport.ok === true && selectorReport.reads.screen === "Library", "debug ui follows the main navigation through Workbench and opens the Library import dialog by role");

  const creation = runDebug(["ui", "--script", "ui-creation-review"], { timeout: 180000 });
  assert(creation.status === 0, "debug ui runs the creation review scenario: " + creation.stderr);
  const creationReport = parseJson(creation.stdout, "debug ui creation");
  assert(creationReport.ok === true && creationReport.reads.goofId === "chats-raise-the-score" && creationReport.reads.screen === "Workbench", "debug ui creation scenario reviews, builds, revises and answers");
}

async function caseValidate() {
  const passing = runDebug(["validate", "--source", join(repoRoot, "e2e", "fixtures", "audio-cue")]);
  assert(passing.status === 0, "debug validate passes the audio-cue fixture: " + passing.stderr);
  const passingReport = parseJson(passing.stdout, "debug validate passing");
  assert(passingReport.ok === true && passingReport.status === "ready" && passingReport.errors.length === 0, "debug validate reports a ready goof");
  assert(passingReport.tests.length > 0 && passingReport.tests.every((test) => test.status === "passed"), "debug validate reports scenario results");

  const brokenRoot = tempDir("goofs-debug-validate-");
  try {
    const source = join(brokenRoot, "audio-cue");
    cpSync(join(repoRoot, "e2e", "fixtures", "audio-cue"), source, { recursive: true });
    writeFileSync(join(source, "logic.test.ts"), `export const scenarios = [
  {
    id: "broken",
    seed: 1,
    steps: [
      { atMs: 0, event: { type: "custom", name: "bump" }, expect: [{ path: "count", equals: 99 }] },
    ],
  },
];
`);
    const failing = runDebug(["validate", "--source", source]);
    assert(failing.status !== 0, "debug validate exits nonzero on a failing fixture");
    const failingReport = parseJson(failing.stdout, "debug validate failing");
    assert(failingReport.ok === false, "debug validate reports ok false for a failing fixture");
    assert(failingReport.tests.some((test) => test.status === "failed" && test.message && test.message.includes("count")), "debug validate prints failing scenario details");
  } finally {
    rmSync(brokenRoot, { recursive: true, force: true });
  }
}

async function caseOverlayAndAudio() {
  const shotDir = tempDir("goofs-debug-overlay-");
  try {
    const screenshot = join(shotDir, "overlay.png");
    const overlay = runDebug([
      "overlay",
      "--goof", "audio-cue",
      "--source", join(repoRoot, "e2e", "fixtures", "audio-cue"),
      "--instance", "ac",
      "--audio",
      "--eval", "window.__GOOFS_OVERLAY__.getAudioEvents().length",
      "--screenshot", screenshot,
    ], { timeout: 180000 });
    assert(overlay.status === 0, "debug overlay succeeds on the audio-cue fixture: " + overlay.stderr + overlay.stdout.slice(-800));
    const report = parseJson(overlay.stdout, "debug overlay");
    assert(report.ok === true && report.ready === true && report.httpStatus === 200, "debug overlay reports a ready overlay page");
    assert(report.errors.length === 0 && report.overlayError === null, "debug overlay reports no console or page errors");
    assert(Array.isArray(report.health) && !report.health.some(event => event.kind === "scene"), "a DOM audio overlay leaves the scene backend idle");
    assert(report.config && report.config.instanceId === "ac" && report.config.audioEnabled === true, "debug overlay reports the redacted boot config summary");
    assert(Array.isArray(report.config.audioCues) && report.config.audioCues.includes("chime"), "debug overlay config lists the allowlisted cues");
    assert(Array.isArray(report.config.assets) && report.config.assets.some((asset) => asset.id === "chime" && asset.hasSha256 && asset.hasUrl), "debug overlay config summarises staged assets");
    assert(report.configError === null && report.config.hasWsUrl === true && report.config.hasViewScript === true, "debug overlay reports config health without exposing URLs");
    assert(Array.isArray(report.console) && Array.isArray(report.pageErrors) && Array.isArray(report.requestFailures) && Array.isArray(report.assetResponses), "debug overlay collects structured console, page error, request failure and asset responses");
    assert(report.assetResponses.some((entry) => entry.status === 200 && entry.contentType.startsWith("audio/wav")), "debug overlay records the served audio asset response");
    assert(Array.isArray(report.scenes) && report.audioState && typeof report.audioState.voiceCount === "number", "debug overlay reports scene summaries and audio state");
    assert(report.audioPlayed === true && report.audioEvents.some((event) => event.type === "play" && event.cue === "chime" && event.ok === true), "debug overlay observes the fixture audio cue");
    assert(report.eval >= 1, "debug overlay evaluates an expression in the page");
    assert(report.url.includes("key=<redacted>") && !report.url.includes("key=null"), "debug overlay redacts the capability in its URL");
    assert(existsSync(screenshot) && statSync(screenshot).size > 0, "debug overlay writes the requested screenshot");
  } finally {
    rmSync(shotDir, { recursive: true, force: true });
  }

  const tone = runDebug(["audio", "--file", join(repoRoot, "scripts", "debug", "scenarios", "fixtures", "tone.wav"), "--expect-non-silent"]);
  assert(tone.status === 0, "debug audio accepts the tone fixture: " + tone.stderr);
  const toneReport = parseJson(tone.stdout, "debug audio tone");
  assert(toneReport.valid === true && toneReport.silent === false && toneReport.rms > 0 && toneReport.peak > 0, "debug audio reports a non-silent tone");
  assert(toneReport.channels === 1 && toneReport.sampleRate === 8000 && toneReport.durationSec === 0.2, "debug audio reports format and duration");

  const silence = runDebug(["audio", "--file", join(repoRoot, "scripts", "debug", "scenarios", "fixtures", "silence.wav"), "--expect-silent"]);
  assert(silence.status === 0, "debug audio accepts the silence fixture: " + silence.stderr);
  const silenceReport = parseJson(silence.stdout, "debug audio silence");
  assert(silenceReport.valid === true && silenceReport.silent === true && silenceReport.peak === 0, "debug audio reports a silent WAV");

  const mismatch = runDebug(["audio", "--file", join(repoRoot, "scripts", "debug", "scenarios", "fixtures", "tone.wav"), "--expect-silent"]);
  assert(mismatch.status !== 0, "debug audio exits nonzero when the silence expectation fails");

  const fixtures = join(repoRoot, "scripts", "debug", "scenarios", "fixtures");
  const clipped = runDebug(["audio", "--file", join(fixtures, "clipped.wav"), "--expect-clipped", "--expect-channels", "1", "--expect-rate", "8000", "--expect-format", "pcm", "--expect-non-silent"]);
  assert(clipped.status === 0, "debug audio accepts the clipped fixture: " + clipped.stderr);
  const clippedReport = parseJson(clipped.stdout, "debug audio clipped");
  assert(clippedReport.clipped === true && clippedReport.clippedSamples === clippedReport.samples && clippedReport.peakNormalized >= 0.999, "debug audio detects clipped samples");

  const stereo = runDebug(["audio", "--file", join(fixtures, "stereo-44k.wav"), "--expect-channels", "2", "--expect-rate", "44100", "--expect-non-silent"]);
  assert(stereo.status === 0, "debug audio accepts the stereo 44k fixture: " + stereo.stderr);
  const stereoReport = parseJson(stereo.stdout, "debug audio stereo");
  assert(stereoReport.channels === 2 && stereoReport.sampleRate === 44100 && stereoReport.durationSec === 0.1 && stereoReport.silent === false && stereoReport.clipped === false, "debug audio reports stereo channel count and rate");

  const chunked = runDebug(["audio", "--file", join(fixtures, "chunked.wav"), "--expect-channels", "1", "--expect-rate", "16000", "--expect-non-silent"]);
  assert(chunked.status === 0, "debug audio accepts the odd-chunk padded fixture: " + chunked.stderr);
  const chunkedReport = parseJson(chunked.stdout, "debug audio chunked");
  assert(chunkedReport.chunks.includes("JUNK") && chunkedReport.chunks.includes("fmt ") && chunkedReport.chunks.includes("data"), "debug audio walks padded chunks");
  assert(chunkedReport.sampleRate === 16000 && chunkedReport.frames === 1600 && chunkedReport.valid === true, "debug audio decodes after an odd-sized chunk");

  const badFormat = runDebug(["audio", "--file", join(fixtures, "tone.wav"), "--expect-format", "float"]);
  assert(badFormat.status !== 0, "debug audio exits nonzero when a format expectation fails");
}

async function caseLiveSmokeAttach() {
  const profile = tempDir("goofs-debug-live-");
  let desktop = null;
  try {
    desktop = await startDesktop({ profile });
    const validation = await desktop.rpc("goofs.validate", { goofId: "rps-battle-royale" });
    assert(validation.ok === true, "the live-smoke fixture validates");
    const instance = await desktop.rpc("instances.create", { goofId: "rps-battle-royale", id: "live-ac" });
    await desktop.rpc("instances.start", { instanceId: "live-ac" });
    const live = runDebug(["live-smoke", "--profile", profile, "--instance", "live-ac", "--scenario", "live-scene-health"], { timeout: 150000 });
    assert(live.status === 0, "debug live-smoke attaches to a running profile: " + live.stderr + live.stdout.slice(-800));
    const report = parseJson(live.stdout, "debug live-smoke");
    assert(report.ok === true && report.overlayReady === true && report.chatSent === false, "debug live-smoke reports the running overlay without posting chat");
    assert(report.url.includes("key=<redacted>") && !report.url.includes(instance.capability), "debug live-smoke redacts the overlay capability");
    assert(report.state && Array.isArray(report.audioEvents), "debug live-smoke reports state and overlay audio data");
    assert(report.config && report.config.instanceId === "live-ac" && report.config.audioEnabled === true, "debug live-smoke reports the overlay boot config summary");
    assert(Array.isArray(report.console) && Array.isArray(report.pageErrors) && Array.isArray(report.requestFailures) && report.audioState, "debug live-smoke reports overlay diagnostics and audio state");
  } finally {
    if (desktop) await desktop.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

async function caseNetworkAndShot() {
  const blocked = runDebug(["ui", "--script", "ui-tts-download"], { timeout: 30000 });
  assert(blocked.status !== 0, "debug ui refuses a network scenario without --allow-network");
  const failure = parseJson(blocked.stderr, "debug ui network gate");
  assert(failure.ok === false && failure.error.tag === "network_required" && failure.error.message.includes("--allow-network"), "the network gate reports a structured error");

  const outDir = tempDir("goofs-debug-shot-out-");
  try {
    const presets = "dashboard,workbench,studio,settings-tts";
    const shot = runDebug(["shot", "--preset", presets, "--profile", "new", "--out", outDir, "--size", "1024x700"], { timeout: 300000 });
    assert(shot.status === 0, "debug shot captures presets on a fresh profile: " + shot.stderr + shot.stdout.slice(-800));
    const report = parseJson(shot.stdout, "debug shot");
    assert(report.ok === true && report.mode === "new" && report.shots.map(entry => entry.preset).join(",") === presets, "debug shot reports each captured preset");
    const captures = new Set();
    for (const entry of report.shots) {
      assert(existsSync(entry.path) && statSync(entry.path).size > 1000, "debug shot wrote " + entry.preset);
      captures.add(sha256Hex(readFileSync(entry.path)));
    }
    assert(captures.size === report.shots.length, "Home, Workbench, Studio and TTS settings produce distinct screenshots");
    assert(!existsSync(report.profile), "debug shot removes its temp profile without --keep");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }

  const unknown = runDebug(["shot", "--preset", "no-such-preset", "--profile", "new"], { timeout: 30000 });
  assert(unknown.status !== 0, "debug shot rejects an unknown preset");
}

async function caseCreate() {
  const scripted = runDebug(["create", "--prompt", "chats raise the score", "--timeout", "60000", "--keep"], { timeout: 120000 });
  assert(scripted.status === 0, "debug create runs a scripted creation to delivery: " + scripted.stderr + scripted.stdout.slice(-1200));
  const report = parseJson(scripted.stdout, "debug create");
  assert(report.ok === true && report.mode === "scripted" && report.stage === "done", "debug create reports a delivered scripted goof");
  assert(report.goofId === "chats-raise-the-score" && report.verification && report.verification.ok === true && report.verification.testsOk === true, "debug create reports the verifier result");
  assert(report.events.includes("contract_approved") && report.events.includes("delivered"), "debug create reports the creation event kinds");
  assert(!scripted.stdout.includes("When a viewer chats"), "debug create does not print contract prompt text");
  const keptMatch = scripted.stderr.match(/kept profile: (.+)/);
  assert(keptMatch, "debug create --keep reports the kept profile path");
  const keptProfile = keptMatch[1].trim();
  try {
    const list = runDebug(["creation", "list", "--profile", keptProfile], { timeout: 45000 });
    assert(list.status === 0, "debug creation list reads a profile: " + list.stderr);
    const listReport = parseJson(list.stdout, "debug creation list");
    assert(listReport.ok === true && listReport.jobs.length >= 1 && listReport.jobs[0].stage === "done", "debug creation list reports the recent job");
    assert(!list.stdout.includes("chats raise the score"), "debug creation list omits prompt text");
    const show = runDebug(["creation", "show", "latest", "--profile", keptProfile, "--trace"], { timeout: 45000 });
    assert(show.status === 0, "debug creation show reads a job trace: " + show.stderr);
    const showReport = parseJson(show.stdout, "debug creation show");
    assert(showReport.ok === true && showReport.job.stage === "done" && showReport.modelCalls.creation.calls >= 2, "debug creation show reports model call metrics");
    assert(showReport.modelCalls.creation.inputTokens > 0 && showReport.modelCalls.creation.outputTokens > 0 && showReport.toolCalls.calls >= 1, "debug creation show reports tokens and tool calls");
    assert(showReport.modelCalls.creation.cachedInputTokens === 0 &&
      showReport.modelCalls.creation.cacheReportedCalls === 1 &&
      showReport.modelCalls.creation.cacheUnknownCalls === 1 &&
      showReport.modelCalls.creation.cacheInvalidCalls === 0 &&
      showReport.modelCalls.creation.cachePromptInputTokens === 100 &&
      showReport.modelCalls.creation.cacheHitRate === 0 &&
      showReport.modelCalls.creation.cacheReportingCoverage === 1 / 2,
      "debug creation show preserves a measured zero cache figure beside an unreported call");
    assert(showReport.modelCalls.build.cachedInputTokens === 64 &&
      showReport.modelCalls.build.cachePromptInputTokens === 100 &&
      showReport.modelCalls.build.cacheReportedCalls === 1 &&
      showReport.modelCalls.build.cacheUnknownCalls === 0 &&
      showReport.modelCalls.build.cacheHitRate === 64 / 100,
      "debug creation show records cached tokens on build steps");
    assert(Array.isArray(showReport.verifications) && showReport.stageDurationsMs.total >= 0, "debug creation show reports verification rounds and timings");
    assert(Array.isArray(showReport.steps) && showReport.steps.some((step) => step.kind === "model_call"), "debug creation show --trace includes agent steps");
    assert(showReport.budgets.agent && showReport.budgets.agent.steps > 0 && showReport.budgets.creationMeter, "debug creation show reports budgets");
    assert(!show.stdout.includes("chats raise the score") && !show.stdout.includes("When a viewer chats"), "debug creation show omits prompt text");
    const bench = runDebug(["creation", "benchmark", "latest", "--profile", keptProfile,
      "--baseline", showReport.job.id, "--input-usd-per-million", "1", "--output-usd-per-million", "2"]);
    const metrics = parseJson(bench.stdout, "creation benchmark");
    const { current, delta } = metrics;
    assert(showReport.processingMs > 0 && showReport.processingMs <= showReport.stageDurationsMs.total &&
      current.processingMs === showReport.processingMs && delta.processingMs === 0, "offline timing counts worker time once");
    assert(bench.status === 0 && current.buildCalls === showReport.modelCalls.build.calls && delta.totalTokens === 0, "offline benchmark compares the same job without new calls");
    assert(current.cachedInputTokens === 64 && current.cachePromptInputTokens === 200 &&
      current.cacheReportedCalls === 2 && current.cacheInvalidCalls === 0 && current.cacheUnknownCalls === 1 &&
      current.cacheHitRate === 64 / 200 && current.cacheReportingCoverage === 2 / 3,
      "benchmark reports measured cache hits and keeps missing separate from zero");
    assert(delta.cachedInputTokens === 0 && delta.cacheHitRate === 0, "offline benchmark compares cache totals without new calls");
    assert(current.totalTokens === current.inputTokens + current.outputTokens &&
      current.inputTokens === showReport.modelCalls.creation.inputTokens + showReport.modelCalls.build.inputTokens,
      "benchmark keeps cached tokens inside prompt tokens without double counting");
    assert(current.estimatedUsd === (current.inputTokens + 2 * current.outputTokens) / 1e6, "spend uses separate input and output rates");
    assert(current.estimatedViewSdkTokensPerCall === 0 && current.estimatedBuildSystemTokens > 0, "private builds skip the overlay reference");
    const suitePath = join(keptProfile, "suite.json");
    const trial = { id: "counter", prompt: "chats raise the score", jobId: current.jobId,
      checks: [{ expect: "The scripted score increases", pass: true }] };
    const score = (cases, ...flags) => {
      writeFileSync(suitePath, JSON.stringify(cases));
      return runDebug(["creation", "suite", suitePath, ...flags]);
    };
    const preview = score([{ ...trial, jobId: undefined }], "--preview");
    assert(preview.status === 0 && !preview.stdout.includes(trial.prompt), "preview needs no profile and hides prompts");
    const scored = score([trial], "--profile", keptProfile);
    const summary = parseJson(scored.stdout, "creation suite");
    assert(scored.status === 0 && summary.behaviorPassed === 1 && summary.completedTiming.p50Ms === current.processingMs &&
      summary.usage.cachedInputTokens === 64 && summary.estimatedUsd === null, "suite uses job metrics and leaves unpriced usage unpriced");
    const rates = ["--input-usd-per-million", "1", "--output-usd-per-million", "2", "--cached-input-usd-per-million", "0.02"];
    const priced = parseJson(score([trial], "--profile", keptProfile, ...rates).stdout, "cache pricing");
    const unknown = current.inputTokens - 200;
    const known = 136 + 64 * .02 + 2 * current.outputTokens;
    assert(unknown > 0 && current.knownFreshInputTokens === 136 && current.unknownCacheInputTokens === unknown &&
      priced.estimatedUsd === null && priced.estimatedUsdLow === (known + unknown * .02) / 1e6 &&
      priced.estimatedUsdHigh === (known + unknown) / 1e6 && priced.runs[0].estimatedUsdLow === priced.estimatedUsdLow,
      "unknown cache usage widens the price range instead of counting as fresh input");
    assert(score([trial], "--profile", keptProfile, "--cached-input-usd-per-million", "1").status !== 0,
      "a cache-read price needs ordinary input and output prices");
    assert(!scored.stdout.includes(trial.prompt) && !scored.stdout.includes(trial.checks[0].expect), "suite omits prompts and check descriptions");
    assert(score([trial, { ...trial, id: "another" }], "--profile", keptProfile).status !== 0, "one job cannot count twice");
    assert(score([{ ...trial, prompt: "different" }], "--profile", keptProfile).status !== 0, "an unrelated job cannot satisfy a case");
    const diagnostics = runDebug(["diagnostics", "latest", "--profile", keptProfile, "--server-dir", join(keptProfile, "test-server")]);
    assert(diagnostics.status === 0, "debug diagnostics reads the latest scripted creation");
    const timeline = parseJson(diagnostics.stdout, "debug diagnostics");
    assert(timeline.jobId === showReport.job.id && timeline.correlation.sessionIds.includes(showReport.job.sessionId),
      "the local timeline resolves the same job and build session as the durable trace");
    for (const event of ["creation.stage", "agent.tool", "sidecar.request", "checker.summary"]) {
      assert(timeline.events.some(row => row.event === event), "the local timeline includes " + event);
    }
    assert(timeline.events.some(row => row.event === "overlay.review" && row.ok && row.viewerOverlay === false &&
      row.visiblePixels === 0 && row.totalPixels > 0), "diagnostics report transparent viewer frames without screenshots");
    assert(timeline.events.every((row, i, rows) => i === 0 || row.tsMs >= rows[i - 1].tsMs), "the timeline is chronological");
    assert(!diagnostics.stdout.includes("chats raise the score") && !diagnostics.stdout.includes("chats-raise-the-score"),
      "the diagnostic timeline includes neither prompt text nor prompt-derived names");
    const replay = runDebug(["creation", "replay", "latest", "--profile", keptProfile], { timeout: 180000 });
    assert(replay.status === 0, "debug creation replay revalidates the saved candidate: " + replay.stderr + replay.stdout.slice(-800));
    const replayReport = parseJson(replay.stdout, "debug creation replay");
    assert(replayReport.ok === true && replayReport.result.status === "ready" && replayReport.result.errors.length === 0, "debug creation replay prints the compact candidate result");
    assert(!replay.stdout.includes("data:image"), "debug creation replay omits embedded preview images");
    const db = new DatabaseSync(join(keptProfile, "goofs.db"));
    try {
      db.prepare(`UPDATE creation_events SET payload_json = json_set(payload_json, '$.cachedInputTokens', 101)
        WHERE job_id = ? AND kind = 'model_call' AND json_extract(payload_json, '$.cachedInputTokens') = 0`).run(showReport.job.id);
    } finally {
      db.close();
    }
    const invalid = runDebug(["creation", "benchmark", showReport.job.id, "--profile", keptProfile]);
    const { current: degraded } = parseJson(invalid.stdout, "invalid cache benchmark");
    assert(degraded.cacheInvalidCalls === 1 && degraded.cacheUnknownCalls === 1 &&
      degraded.cachePromptInputTokens === 100 && degraded.cacheHitRate === 64 / 100 &&
      degraded.totalTokens === current.totalTokens, "invalid cache counts affect neither weighted hits nor usage");
    const complete = new DatabaseSync(join(keptProfile, "goofs.db"));
    try {
      complete.prepare(`UPDATE creation_events SET payload_json = json_set(payload_json, '$.cachedInputTokens', 0)
        WHERE job_id = ? AND kind = 'model_call'`).run(current.jobId);
    } finally { complete.close(); }
    const charge = parseJson(score([trial], "--profile", keptProfile, ...rates).stdout, "complete cache figures");
    assert(charge.usage.unknownCacheInputTokens === 0 && charge.usage.knownFreshInputTokens === current.inputTokens - 64 &&
      charge.estimatedUsd === (current.inputTokens - 64 + 64 * .02 + 2 * current.outputTokens) / 1e6,
      "with full coverage each cache read is priced once, at the cached rate");
    const failed = new DatabaseSync(join(keptProfile, "goofs.db"));
    try {
      failed.prepare(`INSERT INTO agent_steps (session_id, seq, kind, payload_json, created_at)
        SELECT session_id, MAX(seq) + 1, 'model_retry', '{}', MAX(created_at) FROM agent_steps WHERE session_id = ?`)
        .run(showReport.job.sessionId);
      failed.prepare(`INSERT INTO creation_events (job_id, seq, kind, payload_json, created_at)
        SELECT job_id, MAX(seq) + 1, 'model_error', '{}', MAX(created_at) FROM creation_events WHERE job_id = ?`)
        .run(current.jobId);
    } finally { failed.close(); }
    const partial = parseJson(score([trial], "--profile", keptProfile, ...rates).stdout, "failed attempts");
    assert(partial.usage.missingUsageCalls === 2 && partial.usage.calls === charge.usage.calls + 2 &&
      partial.usage.totalTokens === charge.usage.totalTokens && partial.estimatedUsdHigh === null,
      "unmetered failures in conversation and build do not disappear behind a successful retry");
    const broken = new DatabaseSync(join(keptProfile, "goofs.db"));
    try {
      broken.prepare(`UPDATE creation_events SET payload_json = json_set(payload_json, '$.inputTokens', -1, '$.outputTokens', 1.5)
        WHERE job_id = ? AND kind = 'model_call'`).run(current.jobId);
    } finally { broken.close(); }
    const incomplete = parseJson(score([trial], "--profile", keptProfile, ...rates).stdout, "incomplete pricing");
    assert(incomplete.usage.missingUsageCalls === 4 && incomplete.usage.inputTokens === 100 &&
      incomplete.estimatedUsd === null && incomplete.estimatedUsdHigh === null && incomplete.estimatedUsdLow === null,
      "invalid usage stays visible without a misleading full price");
  } finally {
    rmSync(keptProfile, { recursive: true, force: true });
  }

  const missingKey = runDebug(["create", "--prompt", "real prompt", "--real-model", "--base-url", "https://api.minimax.io/v1", "--timeout", "5000"], {
    timeout: 30000,
    env: { LLM_API_KEY: "", GOOFS_BYOK_LLM_KEY: "" },
  });
  assert(missingKey.status !== 0, "debug create --real-model requires an explicit API key");
  const refused = parseJson(missingKey.stderr, "debug create missing key");
  assert(refused.error.message.includes("LLM_API_KEY"), "debug create names the missing API key environment variable without printing a key");

  const loopback = runDebug(["create", "--prompt", "loopback prompt", "--real-model", "--base-url", "http://127.0.0.1:9/v1", "--timeout", "5000"], {
    timeout: 30000,
    env: { LLM_API_KEY: "synthetic-key-must-not-be-used", GOOFS_BYOK_LLM_KEY: "" },
  });
  assert(loopback.status !== 0, "debug create rejects a loopback --real-model endpoint");
  const loopbackFailure = parseJson(loopback.stderr, "debug create loopback refusal");
  assert(loopbackFailure.error.message.includes("base URL") && !loopback.stderr.includes("synthetic-key-must-not-be-used"), "debug create refuses loopback before forwarding any API key");

  const managedProfile = runDebug(["create", "--prompt", "managed prompt", "--managed", "--profile", "new", "--timeout", "5000"], {
    timeout: 30000,
    env: { LLM_API_KEY: "synthetic-key-must-not-be-used", GOOFS_BYOK_LLM_KEY: "" },
  });
  assert(managedProfile.status !== 0, "debug create --managed requires an isolated copied profile");
  const managedProfileFailure = parseJson(managedProfile.stderr, "debug create managed profile");
  assert(managedProfileFailure.error.message.includes("--profile copy") && !managedProfile.stderr.includes("synthetic-key-must-not-be-used"), "debug create refuses --managed without --profile copy before reading keys");

  const managedConflict = runDebug(["create", "--prompt", "managed conflict", "--managed", "--profile", "copy", "--vendor", "minimax", "--timeout", "5000"], {
    timeout: 30000,
    env: { LLM_API_KEY: "", GOOFS_BYOK_LLM_KEY: "" },
  });
  assert(managedConflict.status !== 0, "debug create rejects provider options with --managed");
  const managedConflictFailure = parseJson(managedConflict.stderr, "debug create managed conflict");
  assert(managedConflictFailure.error.message.includes("--managed cannot be combined"), "debug create rejects direct provider options for managed mode");

  const managedServer = runDebug(["create", "--prompt", "managed server", "--managed", "--profile", "copy", "--timeout", "5000"], {
    timeout: 30000,
    env: { LLM_API_KEY: "", GOOFS_BYOK_LLM_KEY: "", GOOFS_SERVER_URL: "https://example.invalid" },
  });
  assert(managedServer.status !== 0, "debug create --managed requires a loopback local server");
  const managedServerFailure = parseJson(managedServer.stderr, "debug create managed server");
  assert(managedServerFailure.error.message.includes("loopback local server"), "debug create refuses managed mode without a loopback server to avoid BYOK fallback");

  for (const [label, args, expected] of [
    ["vendor", ["--vendor", "openai"], "vendor minimax"],
    ["model", ["--model", "gpt-4o-mini"], "model DeepSeek-Flash"],
    ["base-url", ["--base-url", "https://api.openai.com/v1"], "base URL"],
  ]) {
    const conflict = runDebug(["create", "--prompt", "conflict prompt", "--real-model", ...args, "--timeout", "5000"], {
      timeout: 30000,
      env: { LLM_API_KEY: "", GOOFS_BYOK_LLM_KEY: "" },
    });
    assert(conflict.status !== 0, "debug create rejects a conflicting " + label + " option");
    const failure = parseJson(conflict.stderr, "debug create " + label + " conflict");
    assert(failure.error.message.includes(expected) && !failure.error.message.includes("LLM_API_KEY"), "debug create rejects a conflicting " + label + " before reading keys");
  }

  const scriptedConflict = runDebug(["create", "--prompt", "scripted prompt", "--vendor", "minimax", "--timeout", "5000"], {
    timeout: 30000,
    env: { LLM_API_KEY: "", GOOFS_BYOK_LLM_KEY: "" },
  });
  assert(scriptedConflict.status !== 0, "debug create rejects provider options without --real-model");
  const scriptedFailure = parseJson(scriptedConflict.stderr, "debug create scripted provider conflict");
  assert(scriptedFailure.error.message.includes("require --real-model"), "debug create points scripted provider conflicts at --real-model");
}

async function caseTts() {
  const profile = tempDir("goofs-debug-tts-fixture-");
  const wavOut = join(tempDir("goofs-debug-tts-wav-"), "spoken.wav");
  try {
    const localRoot = join(profile, "tts");
    mkdirSync(join(localRoot, "piper", "espeak-ng-data"), { recursive: true });
    mkdirSync(join(localRoot, "models", "piper-lessac-medium"), { recursive: true });
    const wavSource = join(repoRoot, "scripts", "debug", "scenarios", "fixtures", "tone.wav");
    const fakePiper = join(localRoot, "piper", "piper");
    writeFileSync(fakePiper, "#!/bin/sh\nout=\"\"\nwhile [ \"$#\" -gt 0 ]; do\n  if [ \"$1\" = \"-f\" ]; then out=\"$2\"; shift 2; else shift; fi\ndone\ncat >/dev/null\ncp \"" + wavSource + "\" \"$out\"\n");
    chmodSync(fakePiper, 0o755);
    writeFileSync(join(localRoot, "models", "piper-lessac-medium", "en_US-lessac-medium.onnx"), "fake-model");
    writeFileSync(join(localRoot, "models", "piper-lessac-medium", "en_US-lessac-medium.onnx.json"), "{}");
    const tts = runDebug(["tts", "--profile", profile, "--model", "piper-lessac-medium", "--speak", "secret spoken phrase", "--expect-non-silent", "--wav", wavOut], { timeout: 150000 });
    assert(tts.status === 0, "debug tts speaks through an installed local model: " + tts.stderr + tts.stdout.slice(-1000));
    const report = parseJson(tts.stdout, "debug tts");
    assert(report.ok === true && report.model === "piper-lessac-medium" && report.installed === true && report.active === true && report.mode === "local", "debug tts reports the local model state");
    assert(report.spoken && report.spoken.mode === "local" && report.spoken.mime === "audio/wav" && report.spoken.stats.valid === true && report.spoken.stats.silent === false, "debug tts decodes the spoken WAV");
    assert(existsSync(wavOut) && statSync(wavOut).size === report.spoken.audioBytes && report.spoken.stats.durationSec === 0.2, "debug tts writes the requested WAV capture");
    assert(!tts.stdout.includes("secret spoken phrase") && !tts.stderr.includes("secret spoken phrase"), "debug tts never prints the spoken text");
  } finally {
    rmSync(profile, { recursive: true, force: true });
    rmSync(join(wavOut, ".."), { recursive: true, force: true });
  }
}

async function caseRedactionAndCleanup() {
  const secret = "s3cr3t-value-for-redaction";
  const capability = "a".repeat(48);
  const text = redactText("url ?key=" + capability + "\nAuthorization: Bearer abc.def.ghi\nCookie: session=" + secret + "\nvalue " + secret, [secret]);
  assert(!text.includes(capability) && !text.includes("abc.def.ghi") && !text.includes(secret), "redactText hides capabilities, bearer tokens, cookies and known secrets");
  assert(text.includes("key=<redacted>") && text.includes("Authorization: <redacted>") && text.includes("Cookie: <redacted>"), "redactText keeps the secret-bearing labels visible");
  const value = redactValue({
    token: "tok-value",
    installCapabilityPresent: true,
    prompt: "hidden prompt",
    lastChatBody: "hidden chat",
    nested: { count: 2, chatText: "hidden tts" },
  }, [secret]);
  assert(value.token === "<redacted>" && value.prompt === "<redacted>" && value.lastChatBody === "<redacted>" && value.nested.chatText === "<redacted>", "redactValue hides secret and prompt-keyed strings");
  assert(value.installCapabilityPresent === true && value.nested.count === 2, "redactValue preserves boolean and numeric flags");
  const env = redactEnv({ API_KEY: "hidden", GH_TOKEN: "hidden", NORMAL: "visible" });
  assert(env.API_KEY === "<redacted>" && env.GH_TOKEN === "<redacted>" && env.NORMAL === "visible", "redactEnv masks secret-looking environment variables");

  const tmpRoot = tempDir("goofs-debug-tmp-root-");
  try {
    const run = runDebug(["rpc", "ping", "--profile", "new"], { timeout: 45000, env: { TMPDIR: tmpRoot } });
    assert(run.status === 0, "debug rpc runs with a private TMPDIR: " + run.stderr);
    assert(readdirSync(tmpRoot).filter((name) => name.startsWith("goofs-debug-")).length === 0, "debug rpc removes its temp profile");
    const kept = runDebug(["rpc", "ping", "--profile", "new", "--keep"], { timeout: 45000, env: { TMPDIR: tmpRoot } });
    assert(kept.status === 0, "debug rpc --keep succeeds");
    const match = kept.stderr.match(/kept profile: (.+)/);
    assert(match && existsSync(match[1].trim()), "debug rpc --keep reports and keeps the temp profile");
    rmSync(match[1].trim(), { recursive: true, force: true });
    const ui = runDebug(["ui", "--script", "ui-import-error"], { timeout: 45000, env: { TMPDIR: tmpRoot } });
    assert(ui.status === 0, "debug ui runs with private TMPDIR: " + ui.stderr);
    assert(readdirSync(tmpRoot).filter((name) => name.startsWith("goofs-debug-")).length === 0, "debug ui removes its temp profile");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  const home = tempDir("goofs-debug-home-");
  try {
    const live = join(home, ".local", "share", "goofs-factory");
    mkdirSync(live, { recursive: true });
    const installCapability = "b".repeat(48);
    const ticketSecret = "c".repeat(48);
    writeFileSync(join(live, "service.json"), JSON.stringify({
      version: 1,
      port: await freePort(),
      install_capability: installCapability,
      ticket_secret: ticketSecret,
      instances: { "live-shaped": capability },
      re_pair_required: false,
      updated_at: 1797000000000,
    }));
    writeFileSync(join(live, "marker.txt"), "untouched");
    mkdirSync(join(live, "diagnostics"));
    writeFileSync(join(live, "diagnostics", "content-1.jsonl"), "private");
    const before = treeOf(live);
    const copy = join(home, "debug-copy");
    copyProfile(live, copy);
    assert(existsSync(join(copy, "marker.txt")) && !existsSync(join(copy, "diagnostics")),
      "replay and screenshot profiles omit the original diagnostic streams");
    const status = runDebug(["status"], { timeout: 30000, env: { HOME: home } });
    assert(status.status === 0, "debug status reads the default live profile: " + status.stderr);
    const output = status.stdout + status.stderr;
    assert(!output.includes(capability) && !output.includes(installCapability) && !output.includes(ticketSecret), "debug status prints no live profile secrets");
    const statusReport = parseJson(status.stdout, "debug status default profile");
    assert(statusReport.profile === live && statusReport.installCapabilityPresent === true && statusReport.ticketSecretPresent === true, "debug status discovers the default profile without printing secrets");
    assert(treeOf(live) === before, "debug status leaves the live profile untouched");

    for (const args of [
      ["rpc", "ping", "--profile", live],
      ["ui", "--script", "ui-palette-settings", "--profile", live],
    ]) {
      const refused = runDebug(args, { timeout: 30000, env: { HOME: home } });
      assert(refused.status !== 0, "debug refuses to launch on the live profile: " + args[0]);
      assert((refused.stderr + refused.stdout).includes("refusing to launch a test desktop on the live profile"), "the refusal names the live profile guard");
      assert(treeOf(live) === before, "a refused launch leaves the live profile untouched");
    }

    const xdg = join(home, "xdg");
    const beta = join(xdg, "goofs-factory-beta", "profile");
    mkdirSync(beta, { recursive: true });
    writeFileSync(join(beta, "marker.txt"), "untouched");
    const alias = join(home, "beta-alias");
    symlinkSync(beta, alias, "junction");
    const env = { HOME: home, XDG_DATA_HOME: xdg };
    for (const dir of [beta, alias, join(alias, "scratch"), join(xdg, "goofs-factory"),
      join(home, ".local", "share", "goofs-factory-beta", "profile")]) {
      const result = runDebug(["rpc", "ping", "--profile", dir], { env });
      assert(result.status !== 0 && result.stderr.includes("refusing to launch"), "refuse packaged or aliased profile: " + dir);
    }
    const workspaces = [join(home, "Goofs"), join(xdg, "goofs-factory-beta", "Goofs"), join(home, "custom")];
    const shot = (work, ...args) => spawnSync(process.execPath, [join(repoRoot, "scripts/ui-shot.mjs"),
      "--profile", copy, "--work-profile", work, "--out", join(home, "shots"), "--screens", ",", ...args],
      { env: { ...process.env, ...env, USERPROFILE: home, GOOFS_WORKSPACE: workspaces[2],
        GOOFS_UI_SHOT_NO_BUILD: "1", GOOFS_DESKTOP_BIN: process.execPath }, encoding: "utf8", timeout: 5000 });
    for (const dir of [...workspaces, join(home, "unrelated")]) {
      mkdirSync(dir, { recursive: true });
      const marker = join(dir, "mine");
      writeFileSync(marker, "untouched");
      for (const args of [[], ["--refresh-profile"]]) {
        const result = shot(dir, ...args);
        assert(result.status !== 0 && result.stderr.includes("refusing"), "keep existing user files in " + dir);
        assert(readFileSync(marker, "utf8") === "untouched", "refresh preserves user files");
      }
    }
    const owned = join(home, "owned-shot");
    assert(shot(owned).status === 0 && shot(owned, "--refresh-profile").status === 0, "can refresh an owned screenshot copy");
    symlinkSync(workspaces[0], join(copy, "workspace"), "junction");
    const linked = shot(join(home, "linked-copy"));
    assert(linked.status !== 0 && linked.stderr.includes("workspace"), "a copied workspace cannot point into live data");
    mkdirSync(join(owned, "workspace"));
    symlinkSync(workspaces[0], join(owned, "workspace", "goofs"), "junction");
    const reused = shot(owned);
    assert(reused.status !== 0 && reused.stderr.includes("workspace"), "a reused profile cannot redirect the workspace");
    assert(readFileSync(join(workspaces[0], "mine"), "utf8") === "untouched", "the live workspace stays intact");
    for (const work of [join(xdg, "goofs-factory-beta"), copy, join(copy, "scratch")]) {
      const result = spawnSync(process.execPath, [join(repoRoot, "scripts/ui-shot.mjs"),
        "--profile", copy, "--work-profile", work, "--refresh-profile", "--out", join(home, "shots")],
        { env: { ...process.env, ...env, GOOFS_UI_SHOT_NO_BUILD: "1" }, encoding: "utf8", timeout: 5000 });
      assert(result.status !== 0 && result.stderr.includes("refusing to launch"), "guard before refreshing a screenshot profile");
    }
    assert(readFileSync(join(copy, "marker.txt"), "utf8") === "untouched", "refresh preserves the source profile");
    assert(readdirSync(beta).join() === "marker.txt" && !existsSync(join(xdg, "goofs-factory")),
      "debug leaves packaged profiles untouched");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function caseOfflineQa() {
  function removeEvidence(report) {
    assert(/^goofs-qa-[a-zA-Z0-9]{6}$/.test(report.runId), "the QA run owns its output directory");
    const root = existsSync("/tmp/opencode") ? "/tmp/opencode" : "/tmp";
    const dir = join(root, report.runId);
    assert(report.evidenceDir === dir, "only clean up this QA run");
    rmSync(dir, { recursive: true, force: true });
  }
  const canary = "qa-isolation-canary";
  for (const [extra, expected] of [
    [["--profile", canary], 3], [["--managed"], 3], [["--allow-network"], 3],
    [["--case", "../../outside"], 2], [["--unknown"], 2],
  ]) {
    const result = runDebug(["qa", "run", "--case", "phrase-revision", ...extra]);
    assert(result.status === expected && !result.stdout.includes(canary), "QA rejects unsupported inputs before launch");
    assert(parseJson(result.stdout, "qa refusal").checks.length === 0, "a refusal never runs checkpoints");
  }

  const { executeCase } = await import("../../scripts/debug/qa/run.mjs");
  const probe = async (required, run, code, issue) => {
    const { report, exitCode } = await executeCase({ id: "qa-probe", inputs: {}, required, run });
    try {
      assert(exitCode === code && report.firstIssue === issue, `QA reports ${issue}, got ${report.firstIssue}`);
      assert(!JSON.stringify(report).includes(canary), "QA excludes raw errors from the report");
    } finally { removeEvidence(report); }
  };
  await probe(["one", "one"], () => {}, 2, "invalid_checkpoints");
  await probe(["one"], () => {}, 2, "missing_checkpoint");
  await probe(["one"], ({ check }) => check("one", false, 5, 4), 1, "one");
  await probe(["one"], ({ session }) => session("probe", {}, () => {}), 2, "missing_script");
  await probe(["one"], () => { throw new Error(canary); }, 2, "preflight.unavailable");
  const scripts = { creation: { interpret: [] }, agent: [{ message: "unused" }] };
  const scratch = existsSync("/tmp/opencode") ? "/tmp/opencode" : "/tmp";
  const seed = mkdtempSync(join(scratch, "goofs-seed-"));
  const profile = mkdtempSync(join(scratch, "goofs-qa-profile-"));
  try {
    const source = join(seed, "outside.json");
    writeFileSync(source, canary);
    const env = {
      GOOFS_TEST_AGENT_SCRIPT: join(profile, "agent.json"),
      GOOFS_TEST_CREATION_SCRIPT: join(profile, "creation.json"),
    };
    symlinkSync(source, env.GOOFS_TEST_AGENT_SCRIPT);
    writeFileSync(env.GOOFS_TEST_CREATION_SCRIPT, JSON.stringify(scripts.creation));
    const error = await startDesktop({ profile, isolated: true, env })
      .then(async d => { await d.close(); return null; }, e => e);
    assert(error?.message.includes("isolated script") && readFileSync(source, "utf8") === canary,
      "the isolated launcher rejects a script symlink before spawn");
  } finally {
    rmSync(profile, { recursive: true, force: true });
    rmSync(seed, { recursive: true, force: true });
  }
  let interrupted;
  await probe(["one"], ({ session }) => session("interrupt", scripts, async desktop => {
    interrupted = desktop;
    process.emit("SIGINT");
  }), 2, "interrupted");
  assert(interrupted.closed && !existsSync(interrupted.profile), "interrupt closes the isolated desktop and removes its profile");

  const result = runDebug(["qa", "run", "--case", "phrase-revision"], {
    timeout: 240000,
    env: { GOOFS_TEST_BYOK_KEY: canary, GOOFS_TEST_LLM_ROUTES: "1", GOOFS_TEST_AGENT_SCRIPT: canary },
  });
  const report = parseJson(result.stdout, "qa phrase revision");
  assert(result.status === 0 && report.status === "pass", "QA journey failed: " + report.firstIssue);
  try {
    assert(!result.stdout.includes(canary) && !result.stderr.includes(canary), "QA keeps parent credentials out of evidence");
    assert(report.isolation.loopbackOnly && report.isolation.clean && report.isolation.scripted,
      "the running desktop sees only loopback and the allowlisted scripts");
    assert(report.effects.fakeStops === 1 && report.effects.fakeAttempts === 1 && report.effects.externalAccess === "blocked_by_network_namespace",
      "exactly one stop reached only the fake backend");
    for (const id of ["delivery.coverage", "overlay.idle", "overlay.celebration", "overlay.linked", "invalid.control", "failed.review", "manual.review"]) {
      assert(report.checks.some(c => c.id === id && c.status === "pass"), "QA verified " + id);
    }
    const saved = JSON.parse(readFileSync(join(report.evidenceDir, "result.json"), "utf8"));
    assert(JSON.stringify(saved) === JSON.stringify(report), "the atomic QA manifest matches stdout");
    assert(saved.frames.length > 1 && saved.frames.every(f => statSync(join(report.evidenceDir, f.file)).size > 0),
      "the verifier's actual PNGs remain inspectable");
  } finally { removeEvidence(report); }

  const { failedScripts, checkFailedBuild } = await import("./creation-flow.mjs");
  const scratchRoot = existsSync("/tmp/opencode") ? "/tmp/opencode" : "/tmp";
  const secret = "qa-reconstruction-secret-canary";
  const cliEnv = { LLM_API_KEY: secret, GOOFS_TEST_BYOK_KEY: secret };
  const qa = (args, expected, label, timeout = 60000) => {
    const result = runDebug(args, { timeout, env: cliEnv });
    assert(!(result.stdout + result.stderr).includes(secret), label + " keeps the canary out of its output");
    assert(result.status === expected, label + " exits " + expected + " (got " + result.status + "): " + (result.stderr || result.stdout).slice(0, 600));
    return parseJson(result.stdout, label);
  };
  // Hash every file, SQLite sidecars included, after the desktop has closed.
  const digestProfile = (dir) => {
    const rows = [];
    const walk = (current, prefix) => {
      for (const name of readdirSync(current).sort()) {
        const full = join(current, name);
        const relative = prefix ? prefix + "/" + name : name;
        const entry = lstatSync(full);
        if (entry.isSymbolicLink()) rows.push("l:" + relative + ":" + readlinkSync(full));
        else if (entry.isDirectory()) { rows.push("d:" + relative); walk(full, relative); }
        else if (entry.isFile()) rows.push("f:" + relative + ":" + entry.size + ":" + sha256Hex(readFileSync(full)));
      }
    };
    walk(dir, "");
    return rows.join("\n");
  };
  let fixture;
  try {
    fixture = await executeCase({
      id: "qa-reconstruction-source",
      inputs: { case: "failed-build" },
      required: ["reconstruction.source"],
      run: async ({ session, check }) => {
        await session("failed-build", failedScripts, async (desktop) => {
          const failed = await checkFailedBuild(desktop);
          const jobId = failed.id;
          const profile = desktop.profile;
          const dbPath = join(profile, "goofs.db");
          const withDb = (fn) => { const db = new DatabaseSync(dbPath); try { return fn(db); } finally { db.close(); } };
          await desktop.close();
          check("reconstruction.source", Boolean(jobId), true, Boolean(jobId));

          const before = digestProfile(profile);
          const exact = qa(["qa", "inspect", "--job", jobId, "--profile", profile], 0, "qa inspect");
          assert(exact.mode === "inspection" && exact.status === "pass" && exact.jobId === jobId && exact.reasons.length === 0 &&
            exact.evidence?.reference?.kind === "exact" && exact.fidelity?.reconstruction === "inputs_collected",
            "inspect resolves an exact job with reconstruction inputs collected");
          assert(!JSON.stringify(exact).includes("chats raise the score"), "inspect keeps prompt text out of its report");
          const prefix = jobId.slice(0, 8);
          const prefixed = qa(["qa", "inspect", "--job", prefix, "--profile", profile], 0, "qa inspect prefix");
          assert(prefixed.status === "pass" && prefixed.jobId === jobId && prefixed.evidence?.reference?.kind === "prefix", "inspect resolves a unique prefix to the job");

          let reconstructed;
          try {
            const result = runDebug(["qa", "run", "--job", jobId, "--mode", "reconstructed", "--profile", profile], { timeout: 180000, env: cliEnv });
            assert(!(result.stdout + result.stderr).includes(secret), "qa reconstruct keeps the canary out of its output");
            reconstructed = parseJson(result.stdout, "qa reconstruct");
            assert(result.status === 0 && reconstructed.mode === "reconstructed" && reconstructed.status === "pass" && reconstructed.jobId === jobId,
              "reconstruct reports a faithful reproduction of the failed job: " + reconstructed.firstIssue);
            assert(reconstructed.firstIssue == null, "a faithful reproduction has no first issue");
            const checks = reconstructed.checks ?? [];
            for (const id of ["repro.contract", "repro.outcome", "repro.delivery", "repro.running"]) {
              assert(checks.some((entry) => entry.id === id && entry.status === "pass"), "the reconstruction verifies " + id);
            }
            assert(!JSON.stringify(reconstructed).includes("chats raise the score") && !JSON.stringify(reconstructed).includes("data:image"), "the reconstructed report keeps prompt text and images out");
          } finally {
            if (reconstructed?.runId) removeEvidence(reconstructed);
          }
          assert(digestProfile(profile) === before, "inspect and reconstruct leave the source profile unmodified");

          for (const [args, status, reason] of [
            [["qa", "inspect", "--job", "no-such-job", "--profile", profile], 2, "job_missing"],
            [["qa", "inspect", "--job", jobId, "--profile", join(scratchRoot, "goofs-qa-absent-" + Date.now())], 2, "database_missing"],
            [["qa", "inspect", "--job", "../escape", "--profile", profile], 3, "job_reference_unsafe"],
            [["qa", "inspect", "--job", "latest", "--profile", profile], 3, "job_reference_unsafe"],
          ]) {
            const blocked = qa(args, status, "qa inspect " + args[4]);
            assert(blocked.status === (status === 2 ? "blocked" : "safety") && blocked.reasons.includes(reason), "inspect reports " + reason);
          }

          const cloneId = prefix + "clone";
          withDb((db) => {
            const row = db.prepare("SELECT * FROM creation_jobs WHERE id = ?").get(jobId);
            db.prepare("INSERT INTO creation_jobs (id, draft_id, goof_id, stage, contract_revision, request_json, contract_json, result_json, error_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
              .run(cloneId, row.draft_id + "-clone", row.goof_id, row.stage, row.contract_revision, row.request_json, row.contract_json, row.result_json, row.error_json, row.created_at, row.updated_at);
          });
          const ambiguous = qa(["qa", "inspect", "--job", prefix, "--profile", profile], 2, "qa inspect ambiguous");
          assert(ambiguous.status === "blocked" && ambiguous.reasons.includes("job_ambiguous"), "inspect blocks an ambiguous prefix");
          withDb((db) => db.prepare("DELETE FROM creation_jobs WHERE id = ?").run(cloneId));

          const candidateRow = withDb((db) => db.prepare("SELECT key, value FROM settings WHERE key LIKE 'goof.candidate.%' ORDER BY key LIMIT 1").get());
          const candidate = JSON.parse(candidateRow.value);
          withDb((db) => db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ ...candidate, report: { ...candidate.report, treeSha256: "0".repeat(64) } }), candidateRow.key));
          const altered = qa(["qa", "inspect", "--job", jobId, "--profile", profile], 2, "qa inspect altered digest");
          assert(altered.status === "blocked" && altered.reasons.includes("candidate_tree_mismatch"), "inspect blocks an altered candidate digest");
          withDb((db) => db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(candidateRow.value, candidateRow.key));

          const runJob = ["qa", "run", "--job", jobId, "--mode", "reconstructed", "--profile", profile];
          const changeFailure = (message) => withDb(db => {
            const row = db.prepare("SELECT seq, payload_json FROM creation_events WHERE job_id = ? AND kind = 'verification' ORDER BY seq LIMIT 1").get(jobId);
            const payload = JSON.parse(row.payload_json);
            payload.failures[0] = message;
            payload.signature = sha256Hex(payload.failures.join("\n"));
            db.prepare("UPDATE creation_events SET payload_json = ? WHERE job_id = ? AND seq = ?").run(JSON.stringify(payload), jobId, row.seq);
          });
          changeFailure(secret);
          const divergence = qa(runJob, 1, "same count, different failure");
          try {
            assert(divergence.firstIssue === "repro.verifier", "a different verifier failure is a divergence");
          } finally { removeEvidence(divergence); }

          withDb(db => db.prepare("UPDATE settings SET value = ? WHERE key = ?")
            .run(JSON.stringify({ ...candidate, status: "rejected" }), candidateRow.key));
          const rejected = qa(runJob, 2, "rejected candidate");
          assert(rejected.reasons.includes("candidate_rejected") && !rejected.checks.length, "rejected candidate blocks before execution");

          const linkRoot = tempDir("goofs-qa-symlink-");
          try {
            symlinkSync(dbPath, join(linkRoot, "goofs.db"));
            const symlinked = qa(["qa", "inspect", "--job", jobId, "--profile", linkRoot], 3, "qa inspect symlinked profile");
            assert(symlinked.status === "safety" && symlinked.reasons.includes("database_symlink"), "inspect rejects a symlinked database");
          } finally { rmSync(linkRoot, { recursive: true, force: true }); }

          withDb(db => db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(candidateRow.value, candidateRow.key));
          withDb(db => db.prepare("UPDATE creation_jobs SET stage = 'interrupted' WHERE id = ?").run(jobId));
          const interrupted = qa(["qa", "run", "--job", jobId, "--mode", "reconstructed", "--profile", profile], 2, "interrupted job");
          assert(interrupted.reasons.includes("job_interrupted") && !interrupted.checks.length, "an interrupted job stays blocked");
        });
      },
    });
    assert(fixture.exitCode === 0 && fixture.report.status === "pass", "the reconstruction fixture failed: " + fixture.report.firstIssue);
  } finally {
    if (fixture) removeEvidence(fixture.report);
  }

}

export default async function run() {
  await caseOfflineQa();
  await caseStatusRedaction();
  await caseRpc();
  await caseUiScenarios();
  await caseValidate();
  await caseOverlayAndAudio();
  await caseLiveSmokeAttach();
  await caseNetworkAndShot();
  await caseCreate();
  await caseTts();
  await caseRedactionAndCleanup();
}

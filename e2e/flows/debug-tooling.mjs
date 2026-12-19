import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, freePort, tempDir } from "../lib/util.mjs";

function runDebug(args, options = {}) {
  return spawnSync(process.execPath, [join(repoRoot, "scripts", "debug.mjs"), ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: options.timeout ?? 150000,
    input: options.input,
    maxBuffer: 10 * 1024 * 1024,
  });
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

  const creation = runDebug(["ui", "--script", "ui-creation-review"], { timeout: 180000 });
  assert(creation.status === 0, "debug ui runs the creation review scenario: " + creation.stderr);
  const creationReport = parseJson(creation.stdout, "debug ui creation");
  assert(creationReport.ok === true && creationReport.reads.goofId === "chats-raise-the-score" && creationReport.reads.screen === "Goof Studio", "debug ui creation scenario reviews, builds, revises and answers");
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
    assert(Array.isArray(report.health) && report.health.some((event) => event.kind === "scene"), "debug overlay reports health events");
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
}

async function caseLiveSmokeAttach() {
  const profile = tempDir("goofs-debug-live-");
  let desktop = null;
  try {
    desktop = await startDesktop({ profile });
    const fixtureDest = join(desktop.profile, "workspace", "goofs", "audio-cue");
    mkdirSync(fixtureDest, { recursive: true });
    cpSync(join(repoRoot, "e2e", "fixtures", "audio-cue"), fixtureDest, { recursive: true });
    const validation = await desktop.rpc("goofs.validate", { goofId: "audio-cue" });
    assert(validation.ok === true, "the live-smoke fixture validates");
    const instance = await desktop.rpc("instances.create", { goofId: "audio-cue", id: "live-ac" });
    await desktop.rpc("instances.start", { instanceId: "live-ac" });
    const live = runDebug(["live-smoke", "--profile", profile, "--instance", "live-ac"], { timeout: 150000 });
    assert(live.status === 0, "debug live-smoke attaches to a running profile: " + live.stderr + live.stdout.slice(-800));
    const report = parseJson(live.stdout, "debug live-smoke");
    assert(report.ok === true && report.overlayReady === true && report.chatSent === false, "debug live-smoke reports the running overlay without posting chat");
    assert(report.url.includes("key=<redacted>") && !report.url.includes(instance.capability), "debug live-smoke redacts the overlay capability");
    assert(report.state && Array.isArray(report.audioEvents), "debug live-smoke reports state and overlay audio data");
  } finally {
    if (desktop) await desktop.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

export default async function run() {
  await caseStatusRedaction();
  await caseRpc();
  await caseUiScenarios();
  await caseValidate();
  await caseOverlayAndAudio();
  await caseLiveSmokeAttach();
}

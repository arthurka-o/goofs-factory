import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { launchBrowser } from "../../e2e/lib/browser.mjs";
import { WsClient } from "../../e2e/lib/ws.mjs";
import { parseWav } from "./audio.mjs";
import { defaultProfileDir, readService, repoRoot } from "./desktop.mjs";
import { collectOverlay, openOverlayPage, waitForAudioPlay } from "./overlay.mjs";
import { getPath, matches, scenarioPath } from "./ui.mjs";
import { redactText, redactValue, serviceSecrets } from "./redact.mjs";

export function discoverService(profileDir) {
  const profile = resolve(profileDir ?? defaultProfileDir());
  const service = readService(profile);
  if (!service) throw new Error("no service.json in " + profile);
  return {
    profile,
    service,
    port: service.port,
    instances: service.instances ?? {},
    secrets: serviceSecrets(service),
  };
}

function readTwitchToken(profile, key = "goofs/twitch/default/token") {
  const lookup = spawnSync("secret-tool", ["lookup", "service", "goofs-factory", "username", key], {
    encoding: "utf8",
    timeout: 5000,
  });
  if (lookup.status === 0 && lookup.stdout.trim()) {
    try {
      return JSON.parse(lookup.stdout);
    } catch {
      throw new Error("the stored Twitch token is not readable");
    }
  }
  const secretsPath = join(profile, "secrets.json");
  if (existsSync(secretsPath)) {
    try {
      const stored = JSON.parse(readFileSync(secretsPath, "utf8"));
      const raw = stored?.secrets?.[key];
      if (raw) return JSON.parse(raw);
    } catch {
      throw new Error("the profile secret file is not readable");
    }
  }
  throw new Error("no Twitch token found for " + key);
}

function twitchClientId() {
  const configured = process.env.GOOFS_TWITCH_CLIENT_ID;
  if (configured && configured.trim()) return configured.trim();
  const source = readFileSync(join(repoRoot, "apps", "desktop", "src", "integrations", "twitch.rs"), "utf8");
  const match = source.match(/DEFAULT_TWITCH_CLIENT_ID:\s*&str\s*=\s*"([^"]+)"/);
  if (!match) throw new Error("could not read the default Twitch client id");
  return match[1];
}

export async function sendTwitchChat(profile, message) {
  const token = readTwitchToken(profile, "goofs/twitch/default/token");
  if (!token || typeof token.access_token !== "string" || !token.access_token) {
    throw new Error("the stored Twitch token has no access token");
  }
  if (Array.isArray(token.scopes) && !token.scopes.includes("user:write:chat")) {
    throw new Error("the stored Twitch token lacks user:write:chat");
  }
  const clientId = twitchClientId();
  const base = (process.env.GOOFS_TWITCH_HELIX_URL || "https://api.twitch.tv/helix").replace(/\/$/, "");
  const headers = { "Client-Id": clientId, Authorization: "Bearer " + token.access_token };
  const users = await fetch(base + "/users", { headers });
  if (!users.ok) throw new Error("Twitch user lookup failed with HTTP " + users.status);
  const usersBody = await users.json();
  const user = usersBody?.data?.[0];
  if (!user?.id) throw new Error("Twitch returned no user for the stored token");
  const sent = await fetch(base + "/chat/messages", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ broadcaster_id: user.id, sender_id: user.id, message }),
  });
  if (!sent.ok && sent.status !== 204) {
    let detail = "";
    try {
      const body = await sent.json();
      if (body?.message) detail = ": " + String(body.message).slice(0, 200);
    } catch {}
    throw new Error("Twitch chat send failed with HTTP " + sent.status + detail);
  }
  return { sent: true, status: sent.status };
}

function safeStateValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return "<redacted>";
  if (Array.isArray(value)) return "<array>";
  return "<object>";
}

function stateExpectations(expectState) {
  if (!expectState) return [];
  if (Array.isArray(expectState)) return expectState;
  if (Array.isArray(expectState.paths)) return expectState.paths;
  return [expectState];
}

function stateChecksPass(checks, baseline, latest) {
  const target = (state, path) => (state ? (path ? getPath(state, path) : state) : undefined);
  return checks.every((check) => {
    const before = target(baseline, check.path);
    const after = target(latest, check.path);
    if (check.changes === true) return JSON.stringify(before) !== JSON.stringify(after);
    if (check.increases === true) {
      return typeof before === "number" && typeof after === "number" && after > before;
    }
    if ("equals" in check) return matches(after, check.equals);
    if ("notEquals" in check) return !matches(after, check.notEquals);
    return true;
  });
}

export async function runLiveSmoke(options = {}) {
  const scenario = options.scenario ? JSON.parse(readFileSync(scenarioPath(options.scenario), "utf8")) : null;
  if (options["send-chat"] === true) throw new Error("--send-chat needs TEXT");
  const instance = options.instance ?? scenario?.instance;
  if (!instance) throw new Error("--instance ID is required");
  const profileDir = resolve(options.profile ?? defaultProfileDir());
  const discovered = discoverService(profileDir);
  const service = discovered.service;
  const capability = service.instances?.[instance];
  if (!capability) throw new Error("instance " + instance + " is not registered in " + profileDir);
  const timeout = Number(options.timeout ?? scenario?.timeoutMs ?? 30000);
  const secrets = discovered.secrets;
  const pageUrl = "http://127.0.0.1:" + service.port + "/obs/" + encodeURIComponent(instance) + "?key=" + capability;
  const socketUrl = "ws://127.0.0.1:" + service.port + "/ws/obs/" + encodeURIComponent(instance) + "?key=" + capability;
  const sendChat = typeof options["send-chat"] === "string" ? options["send-chat"] : undefined;
  const report = {
    ok: false,
    mode: "live-smoke",
    instance,
    profile: profileDir,
    port: service.port,
    url: redactText(pageUrl, secrets),
    chatSent: false,
  };
  let browser = null;
  let opened = null;
  let ws = null;
  let baselineState = null;
  let latestState = null;
  let audioMessage = null;
  let audioBuffer = null;
  let audioPlayEvent = null;
  let stats = null;
  let failure = null;
  const seenTypes = new Set();
  const checks = stateExpectations(
    scenario?.expect?.state ?? (scenario?.expect?.changes ? [{ changes: true }] : null),
  );
  const requiredTypes = Array.isArray(scenario?.expect?.messageTypes) ? scenario.expect.messageTypes : [];
  const requiredHealthKinds = Array.isArray(scenario?.expect?.healthKinds) ? scenario.expect.healthKinds : [];
  try {
    browser = await launchBrowser();
    opened = await openOverlayPage(browser, pageUrl, { timeoutMs: timeout, secrets });
    if (!opened.ready) failure = opened.readyError ?? "overlay did not become ready";
    let drainMessages = () => {};
    let waitUntil = async () => false;
    if (!failure) {
      try {
        ws = await WsClient.connect(socketUrl, Math.min(timeout, 5000));
        ws.send({ type: "hello", instanceId: instance });
      } catch (error) {
        failure = redactText(error.message ?? String(error), secrets);
      }
    }
    if (!failure) {
      drainMessages = () => {
        const messages = ws.messages.splice(0);
        for (const message of messages) {
          if (!message || typeof message !== "object" || message.__binary) continue;
          if (typeof message.type === "string") seenTypes.add(message.type);
          if (message.type === "state" && message.state && typeof message.state === "object") {
            latestState = message.state;
            if (baselineState === null) baselineState = message.state;
          }
          if (
            message.type === "audio" &&
            message.op === "play" &&
            typeof message.bytes === "string" &&
            message.bytes.length > 0 &&
            !audioMessage
          ) {
            audioMessage = { cue: message.cue ?? null, mime: message.mime ?? null };
            audioBuffer = Buffer.from(message.bytes, "base64");
          }
        }
      };
      waitUntil = async (predicate, milliseconds) => {
        const started = Date.now();
        for (;;) {
          drainMessages();
          if (predicate()) return true;
          if (Date.now() - started > milliseconds) return false;
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
        }
      };
      const gotState = await waitUntil(() => baselineState !== null, Math.min(timeout, 8000));
      if (!gotState) failure = "no state snapshot arrived on the overlay socket";
    }
    if (!failure && sendChat !== undefined) {
      try {
        const result = await sendTwitchChat(profileDir, sendChat);
        report.chatSent = true;
        report.chatStatus = result.status;
      } catch (error) {
        failure = redactText(error.message ?? String(error), secrets);
      }
    }
    if (!failure && sendChat !== undefined) {
      const gotAudio = await waitUntil(() => audioMessage !== null, timeout);
      if (!gotAudio) {
        failure = "no TTS audio clip arrived on the overlay socket before timeout";
      } else {
        const waited = await waitForAudioPlay(opened.page, { timeoutMs: timeout });
        drainMessages();
        audioPlayEvent = waited.event;
        if (!waited.event) {
          const rejected = waited.events.find((event) => event.type === "play" && event.ok === false);
          failure = rejected
            ? "overlay audio play was rejected: " + (rejected.code ?? "unknown")
            : "overlay did not report a successful audio play";
        }
      }
    }
    if (!failure && (checks.length > 0 || requiredTypes.length > 0)) {
      const ready = await waitUntil(
        () => stateChecksPass(checks, baselineState, latestState) && requiredTypes.every((type) => seenTypes.has(type)),
        timeout,
      );
      if (!ready) {
        if (checks.length > 0 && !stateChecksPass(checks, baselineState, latestState)) {
          failure = "state expectations were not met before timeout";
        } else {
          failure = "expected overlay messages were not observed before timeout";
        }
      }
    }
    if (audioBuffer) {
      stats = parseWav(audioBuffer);
      const audioExpectation = scenario?.expect?.audio ?? { nonSilent: true };
      if (sendChat !== undefined || scenario?.expect?.audio) {
        if (!stats.valid) failure = failure ?? "the received audio is not a readable WAV: " + stats.reason;
        else {
          if (audioExpectation.format && audioExpectation.format !== "wav" && stats.format !== audioExpectation.format) {
            failure = failure ?? "the received audio format is " + stats.format + ", expected " + audioExpectation.format;
          }
          if (audioExpectation.nonSilent !== false && stats.silent) failure = failure ?? "the received audio is silent";
          if (typeof audioExpectation.minDurationSec === "number" && stats.durationSec < audioExpectation.minDurationSec) {
            failure = failure ?? "the received audio is shorter than expected";
          }
        }
      }
      if (options.wav) {
        const wavPath = resolve(options.wav);
        mkdirSync(dirname(wavPath), { recursive: true });
        writeFileSync(wavPath, audioBuffer);
        report.wav = wavPath;
      }
    }
    const info = await collectOverlay(opened.page, secrets).catch(() => ({}));
    if (!failure && requiredTypes.length > 0) {
      const missing = requiredTypes.filter((type) => !seenTypes.has(type));
      if (missing.length > 0) failure = "expected overlay messages were not observed: " + missing.join(", ");
    }
    if (!failure && requiredHealthKinds.length > 0) {
      const kinds = new Set((info.health ?? []).map((event) => event.kind));
      const missing = requiredHealthKinds.filter((kind) => !kinds.has(kind));
      if (missing.length > 0) failure = "expected overlay health kinds were not observed: " + missing.join(", ");
    }
    const errors = [...opened.errors];
    if (info.overlayError) errors.push(redactText("overlay: " + info.overlayError, secrets));
    if (!failure && errors.length > 0) failure = "overlay reported errors";
    let stateSummary = null;
    if (baselineState || latestState) {
      const single = scenario?.expect?.state?.path ? scenario.expect.state : null;
      if (single?.path) {
        stateSummary = {
          path: single.path,
          before: safeStateValue(getPath(baselineState, single.path)),
          after: safeStateValue(getPath(latestState, single.path)),
        };
      } else {
        const keys = Array.from(new Set([...Object.keys(baselineState ?? {}), ...Object.keys(latestState ?? {})])).sort();
        stateSummary = {
          changedKeys: keys.filter((key) => JSON.stringify(baselineState?.[key]) !== JSON.stringify(latestState?.[key])),
        };
      }
    }
    const ready = Boolean(opened.ready && info.ready);
    if (!failure && !ready) failure = "overlay did not become ready";
    Object.assign(report, {
      ok: failure === null,
      overlayReady: ready,
      overlayError: info.overlayError ?? opened.overlayError ?? null,
      phase: info.phase ?? null,
      errors: opened.errors,
      console: opened.diagnostics?.console ?? [],
      pageErrors: opened.diagnostics?.pageErrors ?? [],
      requestFailures: opened.diagnostics?.requestFailures ?? [],
      assetResponses: opened.diagnostics?.assetResponses ?? [],
      config: info.config ?? null,
      health: info.health ?? [],
      scenes: info.scenes ?? [],
      audioState: info.audioState ?? null,
      audioEvents: info.audioEvents ?? [],
      audioCalls: info.audioCalls ?? [],
      audio: {
        received: Boolean(audioMessage),
        cue: audioMessage?.cue ?? null,
        mime: audioMessage?.mime ?? null,
        bytes: audioBuffer?.length ?? 0,
        stats: stats ?? null,
        overlayPlay: audioPlayEvent ?? null,
      },
      state: stateSummary,
      seenMessageTypes: Array.from(seenTypes).sort(),
      ...(failure ? { error: failure } : {}),
    });
    return { report: redactValue(report, secrets), ok: failure === null };
  } finally {
    ws?.close();
    if (opened) await opened.page.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
  }
}

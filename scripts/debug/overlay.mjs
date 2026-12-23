import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { launchBrowser } from "../../e2e/lib/browser.mjs";
import { openDesktop, profileSecrets, readService, defaultProfileDir } from "./desktop.mjs";
import { copyGoofSource, goofIdFromSource } from "./goof.mjs";
import { redactText, redactValue, serviceSecrets } from "./redact.mjs";

const MAX_DIAGNOSTIC_ENTRIES = 100;

function pushBounded(list, entry) {
  list.push(entry);
  if (list.length > MAX_DIAGNOSTIC_ENTRIES) list.shift();
}

export async function openOverlayPage(browser, url, options = {}) {
  const page = await browser.newPage();
  const errors = [];
  const secrets = options.secrets ?? [];
  const timeout = options.timeoutMs ?? 15000;
  const diagnostics = {
    console: [],
    pageErrors: [],
    requestFailures: [],
    assetResponses: [],
  };
  page.on("pageerror", (error) => {
    const message = redactText(error.message ?? error, secrets);
    pushBounded(diagnostics.pageErrors, { message });
    errors.push("pageerror: " + message);
  });
  page.on("console", (message) => {
    const text = redactText(message.text(), secrets);
    pushBounded(diagnostics.console, { type: message.type(), text });
    if (message.type() === "error") errors.push("console: " + text);
  });
  page.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText ?? "failed";
    if (failure === "net::ERR_ABORTED") return;
    const entry = { url: redactText(request.url(), secrets), method: request.method(), failure };
    pushBounded(diagnostics.requestFailures, entry);
    errors.push("requestfailed: " + entry.url + " " + failure);
  });
  page.on("response", (response) => {
    const request = response.request();
    const type = request.resourceType();
    const url = response.url();
    if (!url.includes("/assets/") && type !== "media" && type !== "script") return;
    const entry = {
      url: redactText(url, secrets),
      resourceType: type,
      status: response.status(),
      contentType: response.headers()["content-type"] ?? null,
    };
    pushBounded(diagnostics.assetResponses, entry);
    if (response.status() >= 400) errors.push("asset: " + entry.url + " returned " + entry.status);
  });
  let response = null;
  let ready = false;
  let overlayError = null;
  let readyError = null;
  try {
    response = await page.goto(url, { waitUntil: "load", timeout });
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__ && window.__GOOFS_OVERLAY__.isReady(), null, { timeout });
    ready = true;
  } catch (error) {
    readyError = redactText(error.message ?? String(error), secrets);
    overlayError = await page.evaluate(() => window.__GOOFS_OVERLAY_ERROR__ ?? null).catch(() => null);
  }
  if (overlayError === null && ready) {
    overlayError = await page.evaluate(() => window.__GOOFS_OVERLAY_ERROR__ ?? null).catch(() => null);
  }
  return {
    page,
    status: response?.status() ?? null,
    ready,
    overlayError,
    errors,
    readyError,
    diagnostics,
  };
}

export async function collectOverlay(page, secrets = []) {
  const info = await page.evaluate(() => {
    let config = null;
    let configError = null;
    try {
      const raw = document.getElementById("goofs-overlay-config")?.textContent;
      if (raw) {
        const parsed = JSON.parse(raw);
        const assets =
          parsed.assets && typeof parsed.assets === "object"
            ? Object.entries(parsed.assets).map(([id, asset]) => ({
                id,
                mime: asset?.mime ?? null,
                bytes: asset?.bytes ?? null,
                hasSha256: typeof asset?.sha256 === "string" && asset.sha256.length > 0,
                hasUrl: typeof asset?.url === "string" && asset.url.length > 0,
              }))
            : [];
        config = {
          instanceId: parsed.instanceId ?? null,
          audioEnabled: parsed.audioEnabled === true,
          audioCues: Array.isArray(parsed.audioCues) ? parsed.audioCues : [],
          assets,
          hasWsUrl: typeof parsed.wsUrl === "string" && parsed.wsUrl.length > 0,
          hasViewScript: typeof parsed.viewScriptUrl === "string" && parsed.viewScriptUrl.length > 0,
          sceneSpec: parsed.sceneSpec
            ? { sceneId: parsed.sceneSpec.sceneId ?? null, fingerprint: parsed.sceneSpec.fingerprint ?? null }
            : null,
          backend: parsed.backend ?? null,
          quality: parsed.quality ?? null,
        };
      }
    } catch (error) {
      configError = String(error?.message ?? error);
    }
    const api = window.__GOOFS_OVERLAY__;
    return {
      ready: Boolean(api && api.isReady()),
      phase: api?.phase ?? null,
      backend: api?.getBackend?.() ?? null,
      health: api?.getHealth?.() ?? [],
      scenes: api?.getSummaries?.() ?? [],
      audioEvents: api?.getAudioEvents?.() ?? [],
      audioCalls: api?.getAudioCalls?.() ?? [],
      audioState: api?.getAudioState?.() ?? null,
      overlayError: window.__GOOFS_OVERLAY_ERROR__ ?? null,
      config,
      configError,
    };
  }).catch((error) => ({ error: String(error?.message ?? error) }));
  return redactValue(info, secrets);
}

export async function waitForAudioPlay(page, options = {}) {
  const timeout = options.timeoutMs ?? 8000;
  const started = Date.now();
  let events = [];
  for (;;) {
    events = await page.evaluate(() => window.__GOOFS_OVERLAY__?.getAudioEvents?.() ?? []).catch(() => []);
    const match = events.find((event) => event.type === "play" && event.ok === true && (!options.cue || event.cue === options.cue));
    if (match) return { event: match, events, timedOut: false };
    if (Date.now() - started > timeout) return { event: null, events, timedOut: true };
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
}

export async function runOverlay(options = {}) {
  const instance = options.instance;
  if (!instance) throw new Error("--instance ID is required");
  const timeout = Number(options.timeout ?? 15000);
  const audioTimeout = Number(options["audio-timeout"] ?? Math.min(timeout, 8000));
  const live = Boolean(options.live);
  let session = null;
  let browser = null;
  let opened = null;
  let secrets = [];
  let url = "";
  try {
    if (live) {
      const profileDir = resolve(options.profile ?? defaultProfileDir());
      const service = readService(profileDir);
      if (!service) throw new Error("no service.json in " + profileDir);
      const capability = service.instances?.[instance];
      if (!capability) throw new Error("instance " + instance + " is not registered in " + profileDir);
      secrets = serviceSecrets(service);
      url = "http://127.0.0.1:" + service.port + "/obs/" + encodeURIComponent(instance) + "?key=" + capability;
    } else {
      const source = options.source ? resolve(options.source) : null;
      const goofId = options.goof ?? (source ? goofIdFromSource(source).id : instance);
      session = await openDesktop({
        profile: options.profile ?? "new",
        keep: Boolean(options.keep),
        prefix: "goofs-debug-overlay-",
        beforeStart(profile) {
          if (source) copyGoofSource(profile, source, goofId);
        },
      });
      secrets = profileSecrets(session.profile);
      const created = await session.desktop.rpc("instances.create", { goofId, id: instance });
      await session.desktop.rpc("instances.start", { instanceId: instance });
      if (!created.capability) throw new Error("instance " + instance + " has no capability");
      secrets = Array.from(new Set([...secrets, created.capability]));
      url = session.desktop.ready.url + "/obs/" + encodeURIComponent(instance) + "?key=" + created.capability;
    }
    browser = await launchBrowser();
    opened = await openOverlayPage(browser, url, { timeoutMs: timeout, secrets });
    let info = await collectOverlay(opened.page, secrets);
    let audioTimedOut = false;
    if (options.audio && opened.ready) {
      const waited = await waitForAudioPlay(opened.page, { timeoutMs: audioTimeout });
      audioTimedOut = waited.timedOut;
      info = await collectOverlay(opened.page, secrets);
    }
    let evalValue = null;
    let evalSet = false;
    if (options.eval) {
      evalSet = true;
      try {
        evalValue = await opened.page.evaluate(options.eval);
      } catch (error) {
        evalValue = { error: redactText(error.message ?? String(error), secrets) };
      }
    }
    let screenshot = null;
    if (options.screenshot) {
      screenshot = resolve(options.screenshot);
      mkdirSync(dirname(screenshot), { recursive: true });
      await opened.page.screenshot({ path: screenshot, fullPage: true });
    }
    const ready = Boolean(opened.ready && info.ready);
    const overlayError = info.overlayError ?? opened.overlayError ?? null;
    let failure = null;
    if (!ready) failure = opened.readyError ?? "overlay did not become ready";
    else if (overlayError) failure = "overlay reported an error";
    else if (info.configError) failure = "overlay config could not be read";
    else if (!info.config) failure = "overlay config is missing";
    else if (opened.errors.length > 0) failure = "overlay produced errors";
    else if (options.audio && audioTimedOut) failure = "no audio play event observed";
    const diagnostics = opened.diagnostics ?? { console: [], pageErrors: [], requestFailures: [], assetResponses: [] };
    const report = {
      ok: failure === null,
      mode: live ? "live" : "test",
      instance,
      url: redactText(url, secrets),
      httpStatus: opened.status,
      ready,
      phase: info.phase ?? null,
      backend: info.backend ?? null,
      overlayError,
      errors: opened.errors,
      console: diagnostics.console ?? [],
      pageErrors: diagnostics.pageErrors ?? [],
      requestFailures: diagnostics.requestFailures ?? [],
      assetResponses: diagnostics.assetResponses ?? [],
      config: info.config ?? null,
      configError: info.configError ?? null,
      health: info.health ?? [],
      scenes: info.scenes ?? [],
      audioState: info.audioState ?? null,
      audioEvents: info.audioEvents ?? [],
      audioCalls: info.audioCalls ?? [],
      ...(options.audio ? { waitedForAudio: true, audioPlayed: !audioTimedOut } : {}),
      ...(evalSet ? { eval: evalValue ?? null } : {}),
      ...(screenshot ? { screenshot } : {}),
      ...(failure ? { error: failure } : {}),
    };
    return { report: redactValue(report, secrets), ok: failure === null };
  } finally {
    if (opened) await opened.page.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    if (session) await session.close();
  }
}

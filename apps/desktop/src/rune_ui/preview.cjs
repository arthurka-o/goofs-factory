"use strict";

const { spawn } = require("node:child_process");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");

const profile = process.cwd();
let browser, sessionId, endpoint;
let stopping = false;
let sequence = 0;
let pending;

function stop() {
  if (stopping) return;
  stopping = true;
  if (!browser?.pid || browser.exitCode !== null || browser.signalCode !== null) return process.exit();
  setTimeout(() => browser.kill("SIGKILL"), 800);
  try { send("Browser.close", {}, undefined); } catch {}
}

// Never forward Chromium diagnostics, console arguments, navigation URLs or exception text.
process.on("uncaughtException", stop);
process.on("unhandledRejection", stop);
process.on("SIGTERM", stop);
process.stdin.on("end", stop).on("error", stop);
process.stdout.on("error", stop);

function launch() {
  const args = [
    "--headless=new", "--remote-debugging-pipe", "--mute-audio",
    "--user-data-dir=" + join(profile, "data"), "--password-store=basic", "--use-mock-keychain",
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync",
    "--disable-background-networking", "--disable-component-update", "--disable-default-apps",
    "--disable-breakpad", "--disable-dev-shm-usage", "--no-proxy-server",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--js-flags=--max-old-space-size=192",
  ];
  browser = spawn(process.argv[1], [...args, "about:blank"], {
    cwd: profile, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
      TMP: profile, TEMP: profile, TMPDIR: profile, XDG_CACHE_HOME: profile, XDG_CONFIG_HOME: profile,
    },
  });
  browser.once("error", stop).once("exit", () => process.exit());
  browser.stdio[3].on("error", stop);
  browser.stdio[4].on("error", stop).on("end", stop).on("data", receive);
}

// CDP uses NUL-delimited JSON on the inherited pipes. Only one capture command is outstanding.
function send(method, params, sessionId) {
  const id = ++sequence;
  browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  return id;
}

function call(method, params = {}) {
  return new Promise(resolve => {
    pending = { id: send(method, params, sessionId), resolve };
  });
}

let parts = [];
let size = 0;
function receive(chunk) {
  while (chunk.length && !stopping) {
    const end = chunk.indexOf(0);
    const part = end < 0 ? chunk : chunk.subarray(0, end);
    size += part.length;
    if (size > 13 * 1024 * 1024) return stop();
    parts.push(part);
    if (end < 0) return;
    const message = JSON.parse(Buffer.concat(parts, size));
    parts = [];
    size = 0;
    dispatch(message);
    chunk = chunk.subarray(end + 1);
  }
}

function dispatch({ method, params, id, result, error }) {
  if (error || method === "Runtime.exceptionThrown" || method === "Inspector.targetCrashed" ||
      method === "Target.detachedFromTarget" ||
      (method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(params.type))) {
    return stop();
  }
  if (method === "Fetch.requestPaused") {
    const { requestId, request, resourceType } = params;
    const url = new URL(request.url);
    // Fetch.requestPaused can classify a same-origin fetch as XHR, including ticket renewal.
    const shell = ["Document", "Fetch", "XHR"].includes(resourceType) && request.url === endpoint?.href;
    const asset = resourceType !== "Document" && url.origin === endpoint?.origin &&
      url.pathname.startsWith(endpoint.pathname + "/assets/") && url.searchParams.has("ticket");
    const allowed = request.method === "GET" && (shell || asset);
    if (allowed) send("Fetch.continueRequest", { requestId }, sessionId);
    else send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, sessionId);
  }
  if (pending && id === pending.id) {
    pending.resolve(result);
    pending = undefined;
  }
}

async function open() {
  const { browserContextId } = await call("Target.createBrowserContext", { disposeOnDetach: true });
  await call("Browser.grantPermissions", { browserContextId, permissions: [] });
  const { targetId } = await call("Target.createTarget", { url: "about:blank", browserContextId });
  ({ sessionId } = await call("Target.attachToTarget", { targetId, flatten: true }));
  await call("Runtime.enable");
  await call("Fetch.enable");
  await call("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
}

async function resize(line) {
  const [width, height, scale] = JSON.parse(line);
  await call("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: Math.min(scale, 1440 / Math.max(width, height)), mobile: false,
  });
}

// Observe the trusted shell's nonce-checked handshake and diagnostics. The view stays sandboxed.
const health = process.argv[2];

async function capture() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let previous, viewport;
  for await (const line of lines) {
    if (stopping) return;
    if (!browser) {
      launch();
      await open();
      await resize(line);
      viewport = line;
      // Rust releases the private URL only after this byte, so a setup timeout cannot race navigation.
      process.stdout.write("R");
      continue;
    }
    if (!endpoint) {
      endpoint = new URL(line);
      if (!/^http:\/\/127\.0\.0\.1:\d+\/obs\/rehearsal-[a-f0-9]{32}\?key=[a-f0-9]{48}$/.test(endpoint.href)) return stop();
      continue;
    }
    const start = performance.now();
    if (viewport !== line) {
      await resize(line);
      viewport = line;
    }
    if (!previous) {
      const navigation = await call("Page.navigate", { url: endpoint.href });
      if (navigation.errorText) return stop();
    }
    for (;;) {
      const { result } = await call("Runtime.evaluate", { expression: health, returnByValue: true });
      if (result.value === 1) break;
      if (result.value !== 0 || previous || performance.now() - start > 8000) return stop();
      await delay(50);
    }
    const { data } = await call("Page.captureScreenshot", { format: "png", optimizeForSpeed: true });
    const png = Buffer.from(data, "base64");
    if (!png.length) return stop();
    const same = previous?.equals(png);
    previous = png;
    const length = Buffer.alloc(4);
    if (!same) length.writeUInt32LE(png.length);
    await delay(Math.max(0, 1000 / 15 - (performance.now() - start)));
    process.stdout.write(length);
    if (!same) process.stdout.write(png);
  }
}

capture().catch(stop);

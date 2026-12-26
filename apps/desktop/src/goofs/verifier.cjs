const { app, BrowserWindow } = require("electron");
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

app.enableSandbox();
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("js-flags", "--max-old-space-size=256");
app.setPath("userData", resolve("profile"));

async function render() {
  const [width, height] = app.commandLine.getSwitchValue("window-size").split(",").map(Number);
  const win = new BrowserWindow({
    width, height, frame: false, show: false, transparent: true,
    webPreferences: {
      offscreen: true, backgroundThrottling: false, sandbox: true, nodeIntegration: false,
      contextIsolation: true, devTools: false, disableDialogs: true, partition: "overlay",
    },
  });
  const tab = win.webContents;
  const session = tab.session;
  const url = "goofs-check://preview/";
  // Give the page an opaque origin rather than access to local files.
  session.protocol.handle("goofs-check", () => new Response(readFileSync("preview.html"), {
    headers: { "Content-Type": "text/html;charset=utf-8" },
  }));
  session.enableNetworkEmulation({ offline: true });
  tab.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler((_, __, done) => done(false));
  session.on("will-download", event => event.preventDefault());
  session.webRequest.onBeforeRequest(({ url: request }, done) => {
    done({ cancel: request !== url && !/^(data|blob):/.test(request) });
  });
  tab.setWindowOpenHandler(() => ({ action: "deny" }));
  tab.on("will-frame-navigate", event => event.preventDefault());
  tab.on("render-process-gone", () => app.exit(1));
  tab.setAudioMuted(true);
  // Capture a new compositor frame at the virtual deadline, not the last asynchronous paint.
  tab.debugger.attach("1.3");
  const ready = new Promise(done => {
    tab.debugger.on("message", (_, method) => {
      if (method === "Emulation.virtualTimeBudgetExpired") done();
    });
  });
  await tab.loadURL(url);
  await tab.debugger.sendCommand("Emulation.setVirtualTimePolicy", {
    policy: "pauseIfNetworkFetchesPending", budget: 1200,
  });
  await ready;
  const report = await tab.executeJavaScriptInIsolatedWorld(99, [{
    code: 'document.getElementById("preview-report")?.textContent.slice(0, 262144) ?? ""',
  }]);
  const { data } = await tab.debugger.sendCommand("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync("preview.png", Buffer.from(data, "base64"));
  writeFileSync("report.json", report);
}

app.whenReady().then(render).then(() => app.exit(0), () => app.exit(1));

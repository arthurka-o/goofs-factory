import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { startDesktop, ensureReleaseDesktopBuilt, repoRoot, waitForHealth } from "../lib/desktop.mjs";
import { launchBrowser } from "../lib/browser.mjs";
import { WsClient } from "../lib/ws.mjs";
import { assert, assertEqual, expectRpcError, freePort, tempDir, waitFor } from "../lib/util.mjs";
import { join } from "node:path";

function rawRequest(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path,
      method: "GET",
      headers,
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    req.end();
  });
}

export default async function run() {
  const desktop = await startDesktop();
  let browser;
  try {
    const ping = await desktop.rpc("ping");
    assert(ping.pong === true && typeof ping.version === "string" && Number.isInteger(ping.pid), "ping returns pong, version and pid");

    const listed = await desktop.rpc("goofs.list");
    const ids = listed.goofs.map((goof) => goof.id).sort();
    assertEqual(ids, ["chat-chaos-meter", "rps-battle-royale", "tomato-throw"], "the curated goofs are listed");
    for (const goof of listed.goofs) {
      assert(goof.origin === "builtin" && goof.readOnly === true && !goof.lineage, "curated goof " + goof.id + " stays read-only in resources");
      assert(!existsSync(join(desktop.profile, "workspace", "goofs", goof.id)), "curated goof " + goof.id + " is not copied into the workspace at startup");
    }
    for (const id of ids) {
      const validation = await desktop.rpc("goofs.validate", { goofId: id });
      assert(validation.ok === true && validation.status === "ready", "goof " + id + " validates ready");
      assert(validation.report && typeof validation.report.initialState === "object", "validation reports initial state for " + id);
      assert(validation.report.controlsContract?.controls?.length > 0, "validation reports controls for " + id);
    }
    const edited = await desktop.rpc("goofs.edit", { goofId: "rps-battle-royale" });
    assert(edited.origin === "workspace" && edited.readOnly === false && edited.lineage?.kind === "curated" && edited.lineage.parentId === "rps-battle-royale", "editing a curated goof materializes a workspace copy with lineage");
    assert(existsSync(join(desktop.profile, "workspace", "goofs", "rps-battle-royale", "goof.json")), "the editable copy lands in the workspace");
    const controls = readFileSync(join(repoRoot, "goofs", "chat-chaos-meter", "controls.ts"), "utf8");
    await desktop.rpc("agent.workspace.write", { path: "goofs/chat-chaos-meter/controls.ts", content: controls });
    const afterWrite = await desktop.rpc("goofs.list");
    const editedByAgent = afterWrite.goofs.find((goof) => goof.id === "chat-chaos-meter");
    assert(editedByAgent.origin === "workspace" && editedByAgent.lineage?.kind === "curated", "a workspace edit copies a curated goof on first write");
    assert(existsSync(join(desktop.profile, "workspace", "goofs", "chat-chaos-meter", "controls.ts")), "the first edit file is stored in the workspace copy");
    assertEqual(editedByAgent.treeSha256, listed.goofs.find((goof) => goof.id === "chat-chaos-meter").treeSha256, "an unchanged write keeps the curated tree contents");

    const health = await waitForHealth(desktop.ready.url);
    assert(health.ok === true && typeof health.appRelease === "string", "/health reports ok and a release");
    const healthResponse = await fetch(desktop.ready.url + "/health");
    assertEqual(healthResponse.status, 200, "/health returns 200");
    assert(!healthResponse.headers.get("access-control-allow-origin"), "/health has no CORS wildcard");

    const created = await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "ccm" });
    assert(created.status === "stopped" && created.state.meter === 0 && created.capability, "chat-chaos-meter instance is created stopped with a capability");
    const started = await desktop.rpc("instances.start", { instanceId: "ccm" });
    assert(started.status === "running", "chat-chaos-meter starts running");
    for (const [goofId, instanceId] of [["rps-battle-royale", "rps"]]) {
      const instance = await desktop.rpc("instances.create", { goofId, id: instanceId });
      const running = await desktop.rpc("instances.start", { instanceId });
      assert(instance.status === "stopped" && running.status === "running", goofId + " instance starts");
    }

    const port = desktop.ready.port;
    const base = desktop.ready.url;
    const key = created.capability;
    const pairInstance = await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "pairme" });
    const pairIssue = await desktop.rpc("overlay.pair", { instanceId: "pairme" });
    assert(/^\d{6}$/.test(pairIssue.code) && pairIssue.instanceId === "pairme" && pairIssue.expiresAt > Date.now(), "a single-use pairing code is issued for an instance");
    const pairPost = (code, headers = {}) => fetch(base + "/pair", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ code }),
    });
    assertEqual((await pairPost(pairIssue.code, { Origin: "http://evil.example" })).status, 403, "a cross-origin pairing request is refused before consuming the code");
    const paired = await pairPost(pairIssue.code);
    assertEqual(paired.status, 200, "a pairing code is exchanged once");
    const pairedBody = await paired.json();
    assert(pairedBody.ok === true && pairedBody.instanceId === "pairme" && pairedBody.key === pairInstance.capability && pairedBody.url.includes("?key=" + pairInstance.capability), "pairing returns the instance capability and browser-source URL");
    assertEqual((await pairPost(pairIssue.code)).status, 403, "a pairing code is single use");
    assertEqual((await pairPost("bad")).status, 403, "an unknown pairing code is refused");
    const rotated = await desktop.rpc("overlay.rotate", { instanceId: "pairme" });
    assert(rotated.key && rotated.key !== pairInstance.capability && rotated.instanceId === "pairme", "the instance capability rotates");
    assertEqual((await fetch(base + "/obs/pairme?key=" + pairInstance.capability)).status, 403, "the old instance capability stops working");
    assertEqual((await fetch(base + "/obs/pairme?key=" + rotated.key)).status, 200, "the rotated instance capability reaches the overlay");
    const installRotated = await desktop.rpc("overlay.rotate", {});
    assert(installRotated.install === true && /^[0-9a-f]{48}$/.test(installRotated.key), "the install capability rotates");
    const installIssue = await desktop.rpc("overlay.pair", {});
    assert(installIssue.instanceId === null && /^\d{6}$/.test(installIssue.code), "an install pairing code is issued");
    const installPair = await (await pairPost(installIssue.code)).json();
    assert(installPair.install === true && installPair.key === installRotated.key, "an install pairing code returns the rotated install capability");
    await desktop.rpc("instances.delete", { instanceId: "pairme" });
    const pagePath = "/obs/ccm?key=" + key;
    const missing = await fetch(base + "/obs/ccm");
    assertEqual(missing.status, 403, "overlay page without a key is forbidden");
    const wrong = await fetch(base + "/obs/ccm?key=" + "0".repeat(48));
    assertEqual(wrong.status, 403, "overlay page with a wrong key is forbidden");
    const badOrigin = await fetch(base + pagePath, { headers: { Origin: "http://evil.example" } });
    assertEqual(badOrigin.status, 403, "cross-site Origin is forbidden");
    const crossSite = await fetch(base + pagePath, { headers: { "Sec-Fetch-Site": "cross-site" } });
    assertEqual(crossSite.status, 403, "Sec-Fetch-Site cross-site is forbidden");
    const badHost = await rawRequest(port, pagePath, { Host: "evil.example:" + port });
    assertEqual(badHost.status, 403, "a non-loopback Host header is forbidden");
    const assetTraversal = await rawRequest(port, "/obs/ccm/assets/..?key=" + encodeURIComponent(key));
    assert(assetTraversal.status >= 400 && assetTraversal.status !== 200, "asset traversal is rejected");
    const encodedTraversal = await rawRequest(port, "/obs/ccm/assets/..%2F..%2Fservice.json?key=" + encodeURIComponent(key));
    assert(encodedTraversal.status >= 400 && encodedTraversal.status !== 200, "encoded asset traversal is rejected");
    assert(!assetTraversal.text.includes("ticket_secret") && !encodedTraversal.text.includes("ticket_secret"), "traversal does not leak service secrets");
    const unknownAsset = await fetch(base + "/obs/ccm/assets/" + "a".repeat(64) + "?key=" + key);
    assertEqual(unknownAsset.status, 404, "an unlisted asset hash is not served");

    const probePort = await freePort();
    let probeHits = 0;
    const probeServer = createServer((req, res) => { probeHits += 1; res.end("probe"); });
    await new Promise((resolve, reject) => {
      probeServer.once("error", reject);
      probeServer.listen(probePort, "127.0.0.1", resolve);
    });
    browser = await launchBrowser();
    const page = await browser.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    const requests = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
    page.on("request", (request) => requests.push(request.method() + " " + request.url()));
    const response = await page.goto(base + pagePath, { waitUntil: "load" });
    assertEqual(response.status(), 200, "overlay page loads");
    const cspHeader = response.headers()["content-security-policy"];
    assert(cspHeader && cspHeader.includes("default-src 'none'") && cspHeader.includes("frame-ancestors 'none'"), "shell CSP is strict");
    assert(cspHeader.includes("connect-src 'self' ws://127.0.0.1:" + port), "shell CSP allows only the loopback socket");
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__ && window.__GOOFS_OVERLAY__.isReady() && window.__GOOFS_OVERLAY__.phase === "ready", null, { timeout: 15_000 });
    assert(await page.evaluate(() => window.__GOOFS_OVERLAY__.instanceId === "ccm"), "shell exposes the instance id");

    assertEqual(await page.locator("iframe").getAttribute("sandbox"), "allow-scripts", "view iframe is sandboxed to allow-scripts only");
    const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
    assert(frame, "view iframe exists");
    const frameInfo = await frame.evaluate(async (probeUrl) => {
      const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
      let parentAccess = "allowed";
      try { void window.parent.document; } catch (error) { parentAccess = error.name; }
      let fetchResult = "allowed";
      try { await fetch(probeUrl, { mode: "cors" }); } catch (error) { fetchResult = error.name; }
      return {
        origin: window.origin,
        csp: meta?.getAttribute("content") ?? "",
        parentAccess,
        fetchResult,
        text: document.getElementById("root")?.innerText ?? "",
        stage: (() => { const el = document.querySelector(".gf-stage-frame"); if (!el) return null; const rect = el.getBoundingClientRect(); return { width: rect.width, height: rect.height }; })(),
        card: (() => { const el = document.querySelector(".gf-card"); if (!el) return null; const rect = el.getBoundingClientRect(); return { width: rect.width, height: rect.height }; })(),
      };
    }, "http://127.0.0.1:" + probePort + "/escape");
    assertEqual(frameInfo.origin, "null", "iframe has an opaque origin");
    assert(frameInfo.csp.includes("connect-src 'none'"), "iframe CSP forbids all network connections");
    assert(frameInfo.csp.includes("default-src 'none'"), "iframe CSP defaults to none");
    assert(frameInfo.parentAccess === "SecurityError", "iframe cannot reach the parent document");
    assert(frameInfo.fetchResult !== "allowed", "iframe network fetch is blocked by CSP");
    assertEqual(probeHits, 0, "blocked iframe fetch never reached the probe server");
    assert(frameInfo.text.toLowerCase().includes("chat chaos") && frameInfo.text.includes("Threshold 60"), "view renders initial state and controls");
    assert(frameInfo.stage && frameInfo.stage.width > 0 && frameInfo.stage.height > 0, "view stage has real layout height");
    assert(frameInfo.card && frameInfo.card.width > 0 && frameInfo.card.height > 0, "view card is visibly laid out");
    assert(!requests.some((entry) => entry.includes(String(probePort))), "the overlay page made no request to the probe server");

    const wsUrl = base.replace(/^http/, "ws") + "/ws/obs/ccm?key=" + key;
    const ws = await WsClient.connect(wsUrl);
    ws.send({ type: "hello", instanceId: "ccm" });
    const initial = await ws.next((message) => message.type === "state", 4000, "initial state snapshot");
    assert(initial.state && initial.state.meter === 0 && initial.rev >= 1, "overlay socket sends the initial state");
    await expectRpcError(desktop.rpc("instances.controls.set", {
      instanceId: "ccm", controls: { threshold: 70, unknown: true },
    }), "control_unknown");
    const untouched = await desktop.rpc("instances.get", { instanceId: "ccm" });
    assert(untouched.controls.threshold === 60 && untouched.rev === initial.rev, "invalid batch dispatches no events");
    const controlsResult = await desktop.rpc("instances.controls.set", { instanceId: "ccm", controlId: "threshold", value: 75 });
    assert(controlsResult.state.threshold === 75 && controlsResult.controls.threshold === 75, "controls.set updates state and controls");
    const eventResult = await desktop.rpc("instances.event", { instanceId: "ccm", event: { type: "chat", user: "alice", text: "!chaos 50" } });
    assert(eventResult.state.meter === 50 && eventResult.state.commands === 1, "a chat command updates the meter");
    const wsState = await ws.next((message) => message.type === "state" && message.state?.meter === 50 && message.controls?.threshold === 75, 5000, "updated overlay state");
    assert(wsState.rev >= 3, "overlay state revision advances");
    const wsControls = await ws.next((message) => message.type === "controls" && message.controls?.threshold === 75, 5000, "updated overlay controls");
    assert(wsControls.controls.threshold === 75, "overlay socket carries controls");
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__ && window.__GOOFS_OVERLAY__.getRev() >= 3, null, { timeout: 5000 });
    const updatedText = await waitFor(() => frame.evaluate(() => document.getElementById("root")?.innerText ?? "").then((text) => (
      text.includes("50%") && text.includes("Threshold 75") ? text : null
    )), { timeout: 5000, label: "view to render updated state" });
    assert(updatedText.includes("50%") && updatedText.includes("Threshold 75"), "view renders the chat update and control change");
    ws.close();

    const snapshot = await desktop.rpc("runner.snapshot", { instanceId: "ccm" });
    assert(snapshot.checkpointId && snapshot.bytesBase64 && snapshot.state.meter === 50, "snapshot captures state and checkpoint");
    const changed = await desktop.rpc("instances.event", { instanceId: "ccm", event: { type: "control", id: "threshold", value: 80 } });
    assertEqual(changed.controls.threshold, 80, "direct input updates the same control projection");
    const raised = await desktop.rpc("instances.event", { instanceId: "ccm", event: { type: "chat", user: "alice", text: "!hype" } });
    assert(raised.state.meter === 60, "a second chat event advances the meter");
    const restored = await desktop.rpc("runner.restore", { instanceId: "ccm", checkpointId: snapshot.checkpointId });
    assert(restored.state.meter === 50 && restored.controls.threshold === 75, "restore returns to the snapshot state and controls");
    const stepped = await desktop.rpc("runner.step", { instanceId: "ccm" });
    assert(stepped.instanceId === "ccm" && typeof stepped.done === "boolean" && stepped.state.meter === 50, "runner.step reports its result");
    const forked = await desktop.rpc("runner.fork", { instanceId: "ccm", label: "branch" });
    assert(forked.label === "branch" && forked.state.meter === 50, "runner.fork returns an independent branch state");

    await desktop.rpc("instances.event", { instanceId: "ccm", event: { type: "chat", user: "alice", text: "!hype" } });
    const stopped = await desktop.rpc("instances.stop", { instanceId: "ccm" });
    assert(stopped.status === "stopped" && stopped.state.meter === 60, "stop persists the durable state");
    await expectRpcError(desktop.rpc("instances.controls.set", {
      instanceId: "ccm", controlId: "threshold", value: 90,
    }), "instance_not_running");
    const restarted = await desktop.rpc("instances.start", { instanceId: "ccm" });
    assert(restarted.status === "running" && restarted.state.meter === 60 && restarted.controls.threshold === 75, "restart restores durable state and controls");

    const deleted = await desktop.rpc("instances.delete", { instanceId: "ccm" });
    assert(deleted.deleted === true, "instance delete succeeds");
    let missingInstance = null;
    try { await desktop.rpc("instances.get", { instanceId: "ccm" }); } catch (error) { missingInstance = error; }
    assert(missingInstance && missingInstance.code === "not_found", "deleted instance is missing");

    assertEqual(await fetch(base + "/obs/ccm?key=" + key).then((r) => r.status), 404, "deleted instance overlay is gone");
    assert(pageErrors.length === 0, "zero page errors: " + pageErrors.join("; "));
    const unexpectedConsole = consoleErrors.filter((message) => !message.includes(String(probePort)));
    assert(unexpectedConsole.length === 0, "zero unexpected console errors: " + unexpectedConsole.join("; "));

    await new Promise((resolve) => probeServer.close(resolve));
  } finally {
    if (browser) await browser.close();
    await desktop.close();
  }

  const releaseBin = ensureReleaseDesktopBuilt();
  for (const flags of [["--test-mode"], ["--test-rpc"]]) {
    const profile = tempDir("goofs-e2e-release-");
    try {
      const args = ["--headless", ...flags, "--profile", profile];
      if (flags.includes("--test-mode")) args.push("--port", "0");
      const result = spawnSync(releaseBin, args, { encoding: "utf8", timeout: 10_000 });
      assert(result.status !== 0, "release build rejects " + flags.join(" ") + " with a nonzero exit");
      assert(result.status === 2, "release build exits with CLI error code 2 for " + flags.join(" "));
      assert(!result.stdout.includes('"event":"ready"'), "release build does not start a server for " + flags.join(" "));
      assert(/test-tooling/.test(result.stderr), "release build explains the missing test-tooling feature");
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  }
}

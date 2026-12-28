import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { launchBrowser } from "../lib/browser.mjs";
import { assert, assertEqual, waitFor } from "../lib/util.mjs";
import { WsClient } from "../lib/ws.mjs";

const SCENE_ID = "rps-battle-royale";
const SCENE_ERROR_PATTERN = /invalid message|unknown scene spec field|generation mismatch|batch frame was rejected|built an invalid message/i;

function missingResourceLabel(response) {
  let path = "";
  try { path = new URL(response.url()).pathname; } catch { path = ""; }
  if (path === "/favicon.ico") return "missing favicon";
  let route = "unmatched route";
  if (path === "/health") route = "/health";
  else if (path === "/pair") route = "/pair";
  else if (/^\/obs\/[^/]+$/.test(path)) route = "/obs/:instance";
  else if (/^\/obs\/[^/]+\/assets\/[^/]+$/.test(path)) route = "/obs/:instance/assets/:hash";
  else if (/^\/ws\/obs\/[^/]+$/.test(path)) route = "/ws/obs/:instance";
  let type = "unknown";
  try { type = response.request().resourceType(); } catch {}
  return "missing overlay resource (" + type + ", " + route + ")";
}

async function openOverlay(browser, url, deviceScaleFactor = 1) {
  const page = await browser.newPage({ deviceScaleFactor });
  const errors = [];
  page.on("response", response => {
    if (response.status() === 404) errors.push(missingResourceLabel(response));
  });
  page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  const response = await page.goto(url, { waitUntil: "load" });
  assertEqual(response.status(), 200, "overlay page loads");
  await page.waitForFunction(() => window.__GOOFS_OVERLAY__ && window.__GOOFS_OVERLAY__.isReady(), null, { timeout: 15_000 });
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
  assert(frame, "overlay view iframe exists");
  return { page, frame, errors };
}

async function checkSceneFallback(browser, url) {
  const health = readFileSync(join(repoRoot, "apps/desktop/src/rune_ui/preview/health.js"), "utf8");
  for (const allowCanvas of [true, false]) {
    const page = await browser.newPage();
    try {
      await page.addInitScript(allow => {
        if (window !== window.top) return;
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
          if (this.id === "goofs-scene-canvas" && !(allow && kind === "2d")) return null;
          return original.call(this, kind, ...args);
        };
      }, allowCanvas);
      await page.goto(url).catch(() => { throw new Error("could not load the scene fallback fixture"); });
      await page.waitForFunction(() => {
        const api = window.__GOOFS_OVERLAY__;
        return api && (api.isReady() || api.phase === "failed") && (api.getBackend() ||
          api.getHealth().some(e => e.message.includes("no scene backend")));
      });
      const result = await page.evaluate(health);
      assertEqual(result, allowCanvas ? 1 : -1, allowCanvas ?
        "successful canvas fallback keeps inline preview healthy" : "no renderer fails the shared inline preview probe");
      if (allowCanvas) assertEqual(await page.evaluate(() => window.__GOOFS_OVERLAY__.getBackend()), "canvas2d", "GPU failure uses Canvas");
    } finally {
      await page.close();
    }
  }
}

async function checkInfoWidgets(desktop, browser) {
  const goofId = "chat-identity";
  const dir = join(desktop.profile, "workspace", "goofs", goofId);
  cpSync(join(repoRoot, "e2e", "fixtures", goofId), dir, { recursive: true });
  writeFileSync(join(dir, "view.tsx"), `import { Image, InfoWidget, Stage, useViewport } from "@goofs/overlay-primitives";
import type { ViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: ViewProps<State>) {
  const { width, height, dpr } = useViewport();
  return <>
    <InfoWidget label="Daily goal" headline="Messages" meta={state.chats + " / 4"}
      rows={[{ key: "today", label: "Today", value: state.chats, percent: state.chats * 25, highlight: state.chats >= 4 }]} />
    {state.lastAuthor === "Image" && <Image asset={"green" + ".png"} alt="Tomato" />}
    <Stage width={960} height={540}>
      <InfoWidget label="Recent players" position="bottom-right" headline={state.lastAuthor || "Join in"}
        meta={width + "x" + height + "@" + dpr}
        rows={state.recent.slice(0, -1).reverse().map((m, i) => ({ key: m.id, label: m.author, rank: i + 2 }))} />
    </Stage>
  </>;
}`);
  assert((await desktop.rpc("goofs.validate", { goofId })).ok, "the SDK and bundler accept information widgets");
  const { capability } = await desktop.rpc("instances.create", { goofId, id: "widgets" });
  await desktop.rpc("instances.start", { instanceId: "widgets" });
  const dpr = 1.5;
  const { page, frame, errors } = await openOverlay(browser, desktop.ready.url + "/obs/widgets?key=" + capability, dpr);
  await frame.getByText("Join in").waitFor();
  const meter = frame.getByRole("meter", { name: "Today" });
  assertEqual(await meter.getAttribute("aria-valuenow"), "0", "the empty goal has a visible zero");
  for (const author of ["Ivy", "Тим", "Sol", "Mira", "OneVeryLongDisplayName"]) {
    await desktop.rpc("instances.event", { instanceId: "widgets", event: { type: "chat", message: { id: author, author, body: "hi" } } });
  }
  await frame.getByText("OneVeryLongDisplayName").waitFor();
  await frame.getByText("Тим").waitFor();
  assertEqual(await meter.getAttribute("aria-valuenow"), "100", "goal progress stops at full");
  const bounds = [];
  for (const width of [960, 1920]) {
    const height = width * 9 / 16;
    await page.setViewportSize({ width, height });
    await frame.getByText(width + "x" + height + "@" + dpr, { exact: true }).waitFor();
    await frame.waitForFunction(w => document.querySelector(".gf-stage").getBoundingClientRect().width === w, width);
    const [goal, players] = await frame.locator("section").evaluateAll(cards => cards.map(c => c.getBoundingClientRect().toJSON()));
    assert(goal.x > 0 && goal.y > 0 && goal.right < players.x && players.right < width && players.bottom < height,
      "the two widgets stay on opposite edges at " + width);
    bounds.push(players);
  }
  assert(Math.abs(bounds[1].width - 2 * bounds[0].width) < 1, "the widget scales with the viewport");
  assertEqual(errors, [], "information widgets render without browser errors");
  await desktop.rpc("instances.event", { instanceId: "widgets", event: {
    type: "chat", message: { id: "image", author: "Image", body: "hi" },
  } });
  await frame.locator(".gf-image-placeholder").waitFor({ state: "attached" });
  const health = readFileSync(join(repoRoot, "apps/desktop/src/rune_ui/preview/health.js"), "utf8");
  await waitFor(async () => await page.evaluate(health) === -1,
    { label: "a rejected asset request cannot leave a healthy placeholder", timeout: 3000 });
  await page.close();
  await desktop.rpc("instances.stop", { instanceId: "widgets" });
}

function sceneHealthErrors(health) {
  return health.filter((event) => SCENE_ERROR_PATTERN.test(event.message));
}

/** Decodes a screenshot in a disposable page and reports its real alpha. */
async function readAlpha(browser, screenshot) {
  const probe = await browser.newPage();
  try {
    await probe.goto("about:blank");
    return await probe.evaluate(async (base64) => {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      let maxAlpha = 0;
      let cornerMaxAlpha = 0;
      const bounds = { minX: bitmap.width, minY: bitmap.height, maxX: -1, maxY: -1 };
      const colors = new Map();
      for (let y = 0; y < bitmap.height; y += 1) {
        for (let x = 0; x < bitmap.width; x += 1) {
          const base = (y * bitmap.width + x) * 4;
          const alpha = data[base + 3];
          if (alpha > maxAlpha) maxAlpha = alpha;
          if (x >= bitmap.width - 64 && y >= bitmap.height - 64 && alpha > cornerMaxAlpha) cornerMaxAlpha = alpha;
          if (alpha === 0) continue;
          bounds.minX = Math.min(bounds.minX, x);
          bounds.minY = Math.min(bounds.minY, y);
          bounds.maxX = Math.max(bounds.maxX, x);
          bounds.maxY = Math.max(bounds.maxY, y);
          const key = [data[base], data[base + 1], data[base + 2], alpha].join(",");
          colors.set(key, (colors.get(key) ?? 0) + 1);
        }
      }
      const topColors = [...colors.entries()].sort((left, right) => right[1] - left[1]).slice(0, 5);
      return { width: bitmap.width, height: bitmap.height, maxAlpha, cornerMaxAlpha, bounds, topColors };
    }, screenshot.toString("base64"));
  } finally {
    await probe.close();
  }
}

function isTransparent(color) {
  return color === "transparent" || color === "rgba(0, 0, 0, 0)";
}

const RUNTIME_BIT_SELECTOR =
  '[id*="debug" i],[class*="debug" i],[id*="status" i],[class*="status" i],[id*="placeholder" i],[class*="placeholder" i],[id*="loading" i],[class*="loading" i],[id*="error" i],[class*="error" i]';

function decodeBatchHeader(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input, "base64");
  assert(bytes.length >= 64, "batch frame has a full GFSB header");
  return {
    magic: bytes.readUInt32LE(0),
    version: bytes.readUInt8(4),
    frameType: bytes.readUInt8(5),
    flags: bytes.readUInt16LE(6),
    sceneId: bytes.subarray(8, 40).toString("utf8").replace(/\0.*$/, ""),
    generation: bytes.readUInt32LE(40),
    seq: bytes.readUInt32LE(44),
    tick: bytes.readUInt32LE(48),
    opCount: bytes.readUInt8(52),
    payload: bytes.readUInt32LE(56),
    byteLength: bytes.length,
  };
}

async function checkScopedClear(desktop, browser) {
  const goofId = "scene-clear";
  const dir = join(desktop.profile, "workspace", "goofs", goofId);
  cpSync(join(repoRoot, "goofs", SCENE_ID), dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "goof.json"), "utf8"));
  manifest.id = goofId;
  manifest.state = "probe.ts";
  manifest.permissions = manifest.permissions.filter(p => p.action !== "scene.draw");
  for (const id of ["stage", "scene-0"]) {
    manifest.permissions.push({ action: "scene.draw", resource: "scene/" + id, effect: "allow" });
  }
  writeFileSync(join(dir, "goof.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "view.tsx"), `
    import { SceneCanvas, Stage, Text, useScene } from "@goofs/overlay-primitives";
    export default function View() {
      return <Stage width={1920} height={1080}>
        <SceneCanvas sceneId="stage" /><SceneCanvas sceneId="scene-0" />
        <Text>Stage: {useScene("stage").summary?.requestedCount ?? -1}</Text>
      </Stage>;
    }`);
  writeFileSync(join(dir, "logic.test.ts"), `export const scenarios = [{ id: "clear", steps: [
    { atMs: 0, event: { type: "chat", message: { id: "m1", author: "test", body: "fill" } }, expect: [{ path: "result", equals: "accepted" }] },
    { atMs: 1, event: { type: "chat", message: { id: "m2", author: "test", body: "clear" } }, expect: [{ path: "result", equals: "accepted" }] },
  ] }];`);
  writeFileSync(join(dir, "probe.ts"), `
    export const stateContract = {
      id: "scene-clear",
      schema: { type: "object", additionalProperties: false, required: ["result"],
        properties: { result: { type: "string", maxLength: 500 } } },
    };`);
  writeFileSync(join(dir, "panel.tsx"), `
    import { ui } from "@goofs/goof-sdk";
    export default function Panel() { return <ui.screen><ui.text value="Scene clear" /></ui.screen>; }`);
  writeFileSync(join(dir, "logic.ts"), `
    import { defineGoof } from "@goofs/goof-sdk";
    import { sceneSpec, encodeBatch } from "./scene";
    export default defineGoof({
      name: "scene-clear",
      initialState: { result: "" },
      async run(ctx) {
        let seq = 9;
        let stageGeneration = 0;
        for (;;) {
          const e = await ctx.nextEvent();
          if (!e) break;
          if (e.type !== "chat") continue;
          const input = e.message.body;
          try {
            if (input === "fill") {
              if (seq === 9) {
                await ctx.scene.batch("stage", encodeBatch("stage", 99, 100, 100, [], []));
              }
              seq++;
              for (const sceneId of ["scene-0", "stage"]) {
                const { generation } = await ctx.scene.draw({ sceneId, spec: sceneSpec(sceneId, "probe") });
                if (sceneId === "stage") stageGeneration = generation;
                const entity = { id: 1, x: sceneId === "stage" ? 600 : 1300, y: 540, red: 255, green: 150, blue: 30, alpha: 255, depth: 1 };
                await ctx.scene.batch(sceneId, encodeBatch(sceneId, generation, seq, seq, [entity], []));
              }
            } else if (input === "stale") {
              const entity = { id: 1, x: 600, y: 540, red: 255, green: 150, blue: 30, alpha: 255, depth: 1 };
              await ctx.scene.batch("stage", encodeBatch("stage", stageGeneration, seq - 1, seq - 1, [entity], []));
              await ctx.scene.batch("scene-0", encodeBatch("scene-0", stageGeneration, seq + 1, seq + 1, [entity], []));
            } else if (input === "redraw") {
              await ctx.scene.draw({ sceneId: "stage", spec: sceneSpec("stage", "probe"), generation: stageGeneration + 1 });
            } else if (input === "mismatch") {
              await ctx.scene.draw({ sceneId: "stage", spec: sceneSpec("scene-0", "probe") });
            } else if (input === "clear") {
              await ctx.scene.emit({ sceneId: "stage", command: { op: "clear" } });
            } else {
              await ctx.scene.emit(JSON.parse(input));
            }
            await ctx.setState({ result: "accepted" });
          } catch (error) {
            await ctx.setState({ result: String(error) });
          }
        }
      },
    });`);
  const validation = await desktop.rpc("goofs.validate", { goofId });
  assert(validation.ok, "the typed scene fixture validates: " + JSON.stringify(validation.report?.diagnostics));
  const scenario = await desktop.rpc("runner.scenario", { goofId });
  assert(scenario.results[0]?.ok, "the simulator returns a usable generation: " + JSON.stringify(scenario.results[0]?.failures));
  const { capability } = await desktop.rpc("instances.create", { goofId, id: goofId });
  const target = { instanceId: goofId };
  await desktop.rpc("instances.start", target);
  const send = async input => {
    const body = typeof input === "string" ? input : JSON.stringify(input);
    await desktop.rpc("instances.event", { ...target, event: { type: "chat", message: { author: "test", body } } });
    return (await desktop.rpc("instances.state", target)).state.result;
  };
  const url = desktop.ready.url + "/obs/" + goofId + "?key=" + capability;
  const { page, errors } = await openOverlay(browser, url);
  const checkCounts = (stage, label) => waitFor(() => page.evaluate(count => {
    const summary = id => window.__GOOFS_OVERLAY__?.getSummary(id);
    return summary("stage")?.drawnCount === count && summary("scene-0")?.drawnCount === 1;
  }, stage), { label, timeout: 8000 });
  const ws = await WsClient.connect(url.replace(/^http/, "ws").replace("/obs/", "/ws/obs/"));
  try {
    ws.send({ _tag: "hello", ticket: capability });
    await ws.next(m => m._tag === "hello.ok", 5000, "scene probe hello");
    const stalled = await browser.newPage();
    try {
      await stalled.clock.install();
      const pixi = await page.evaluate(() => new URL(JSON.parse(document.getElementById("goofs-pixi-backend").textContent), location.href).pathname);
      let requested = false;
      await stalled.route(u => u.pathname === pixi, () => { requested = true; });
      await stalled.goto(url).catch(() => { throw new Error("could not load a late scene"); });
      await stalled.waitForFunction(() => window.__GOOFS_OVERLAY__?.isReady());
      assertEqual(await stalled.evaluate(() => window.__GOOFS_OVERLAY__.getBackend()), null,
        "an empty stage needs no renderer");
      assertEqual(await send("fill"), "accepted", "draw and batch reach both scenes");
      await waitFor(() => requested, { label: "the first batch requests the lazy renderer" });
      await stalled.clock.fastForward(10_000);
      const health = readFileSync(join(repoRoot, "apps/desktop/src/rune_ui/preview/health.js"), "utf8");
      assertEqual(await stalled.evaluate(health), -1, "a stalled renderer cannot certify a blank scene");
    } finally {
      await stalled.close();
    }
    await checkCounts(1, "a batch before the first spec cannot suppress the first valid frame");
    const countInView = count => waitFor(() => page.frameLocator("#goofs-view-frame").getByText("Stage: " + count).isVisible(),
      { label: "sandbox summary reflects " + count + " units", timeout: 4000 });
    await countInView(1);
    await page.setViewportSize({ width: 960, height: 540 });
    await waitFor(() => page.evaluate(() => {
      const canvas = document.getElementById("goofs-scene-canvas");
      return canvas.width === 960 && canvas.height === 540;
    }), { label: "the privileged canvas backing size follows a browser resize at 1x", timeout: 8000 });
    assertEqual(await send("clear"), "accepted", "SDK clear reaches the host");
    await checkCounts(0, "only the requested scene clears");
    await countInView(0);
    const clear = await ws.next(m => m._tag === "scene.command", 5000, "generated clear");
    assertEqual(clear.command, { _tag: "scene.clear" }, "generated clients keep the tagged command");
    await page.reload();
    await checkCounts(0, "replay keeps the cleared scene empty");
    assertEqual(await send("stale"), "accepted", "the runner sent an older frame and a newer sibling frame");
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__.getSummary("scene-0")?.seq === 11);
    assertEqual(await page.evaluate(() => window.__GOOFS_OVERLAY__.getSummary("stage").drawnCount), 0,
      "the older batch cannot resurrect cleared entities after reload");
    assertEqual(await send("fill"), "accepted", "a newer batch replaces a clear");
    await checkCounts(1, "the next batch draws again");
    assert((await send("mismatch")).includes("does not match"), "draw cannot substitute a different scene in the spec");
    assert((await send({ sceneId: "stage", scene_id: "scene-0", command: { op: "clear" } })).includes("disagree"), "conflicting aliases are rejected");
    for (const command of [{ op: "clear", extra: true }, { op: "clear", seed: -1 }, { op: 1 },
      { _tag: "scene.clear", sceneId: "scene-0" }, { _tag: "scene.clear", extra: 1 }]) {
      assert((await send({ sceneId: "stage", command })).includes("goofs_invalid"), "invalid command: " + JSON.stringify(command));
    }
    assert((await send({ sceneId: "private", command: { op: "clear" } })).includes("not granted"), "clear needs a grant for its own scene");
    await checkCounts(1, "rejected requests leave both scenes intact");
    assertEqual(await send({ sceneId: "stage", command: { _tag: "scene.clear" } }), "accepted", "legacy tagged clear is accepted");
    await checkCounts(0, "legacy clear reaches the same scene");
    await page.evaluate(() => {
      const canvas = document.getElementById("goofs-scene-canvas");
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      canvas.dispatchEvent(new Event("webglcontextrestored"));
    });
    await page.waitForFunction(() => window.__GOOFS_OVERLAY__.getSummary("stage").recoveries > 0);
    await checkCounts(0, "context recovery respects the clear");
    assertEqual(await send("fill"), "accepted", "a fresh batch repopulates the stage");
    await checkCounts(1, "the stage holds one unit before replacement");
    await countInView(1);
    assertEqual(await send("redraw"), "accepted", "a new generation can start without a batch");
    await checkCounts(0, "the new generation replaces only its own entities");
    await countInView(0);
    assertEqual(sceneHealthErrors(await page.evaluate(() => window.__GOOFS_OVERLAY__.getHealth())), [], "no rejected overlay frames");
    const health = readFileSync(join(repoRoot, "apps/desktop/src/rune_ui/preview/health.js"), "utf8");
    await page.clock.install();
    await page.evaluate(() => {
      document.getElementById("goofs-scene-canvas").dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    });
    assertEqual(await page.evaluate(health), 1, "the renderer gets time to restore a lost context");
    await page.clock.fastForward(10_000);
    assertEqual(await page.evaluate(health), -1, "a permanently lost surface cannot report a working preview");
    assertEqual(errors, [], "the scene probe has no browser errors");
  } finally {
    ws.close();
    await page.close();
    await desktop.rpc("instances.stop", target);
  }
}

export default async function run() {
  let desktop = await startDesktop();
  let browser;
  try {
    browser = await launchBrowser();
    await checkScopedClear(desktop, browser);

    const emptySource = join(repoRoot, "e2e", "fixtures", "obs-stream-stop");
    const emptyDest = join(desktop.profile, "workspace", "goofs", "obs-stream-stop");
    mkdirSync(emptyDest, { recursive: true });
    cpSync(emptySource, emptyDest, { recursive: true });
    const emptyValidation = await desktop.rpc("goofs.validate", { goofId: "obs-stream-stop" });
    assert(emptyValidation.ok === true, "the empty overlay fixture validates");
    const empty = await desktop.rpc("instances.create", { goofId: "obs-stream-stop", id: "empty" });
    await desktop.rpc("instances.start", { instanceId: "empty" });
    const { page: emptyPage, errors: emptyErrors } = await openOverlay(browser, desktop.ready.url + "/obs/empty?key=" + empty.capability);
    const emptyShot = await readAlpha(browser, await emptyPage.screenshot({ omitBackground: true }));
    assert(emptyShot.width > 0 && emptyShot.height > 0, "the empty overlay screenshot has a viewport");
    assertEqual(emptyShot.maxAlpha, 0, "a mounted empty overlay keeps every pixel transparent " + JSON.stringify({ bounds: emptyShot.bounds, colors: emptyShot.topColors }));
    assertEqual(emptyErrors, [], "the empty overlay produced no page or console errors: " + emptyErrors.join("; "));
    await emptyPage.close();
    await checkInfoWidgets(desktop, browser);

    const rps = await desktop.rpc("instances.create", { goofId: "rps-battle-royale", id: "rps" });
    const rpsStarted = await desktop.rpc("instances.start", { instanceId: "rps" });
    assert(rps.status === "stopped" && rpsStarted.status === "running", "rps instance starts");
    const rpsUrl = desktop.ready.url + "/obs/rps?key=" + rps.capability;
    await checkSceneFallback(browser, rpsUrl);
    const { page: rpsPage, frame: rpsFrame, errors: rpsErrors } = await openOverlay(browser, rpsUrl);

    const backend = await waitFor(() => rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getBackend()),
      { timeout: 8000, label: "the first scene starts the overlay backend" });
    assertEqual(backend, "pixi-webgl2", "the scene renderer defaults to the PixiJS WebGL2 backend");
    const webgl = await rpsPage.evaluate(() => {
      const canvas = document.getElementById("goofs-scene-canvas");
      const context = canvas?.getContext("webgl2");
      return {
        hasCanvas: !!canvas,
        webgl2: typeof WebGL2RenderingContext !== "undefined" && context instanceof WebGL2RenderingContext,
        health: window.__GOOFS_OVERLAY__.getHealth(),
      };
    });
    assert(webgl.hasCanvas && webgl.webgl2, "the privileged scene canvas holds a WebGL2 context");
    assert(webgl.health.some((event) => event.kind === "scene" && event.message.includes("scene backend is " + backend)), "health records the chosen scene backend");

    const summaryA = await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale"));
    assert(summaryA && summaryA.sceneId === "rps-battle-royale", "scene renderer exposes a summary for the rps scene");
    assert(typeof summaryA.specHash === "string" && typeof summaryA.entityHash === "string" && summaryA.layers.some((layer) => layer.sceneId === "rps-battle-royale"), "summary carries deterministic hashes and layer order");
    assert(summaryA.backend === backend, "summary backend matches the shell backend");
    assert(["high", "medium", "low", "potato"].includes(summaryA.qualityTier), "summary reports a valid quality tier");
    const summaryB = await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale"));
    assertEqual(summaryB.entityHash, summaryA.entityHash, "an unchanged scene keeps the same deterministic entity hash");
    assertEqual(summaryB.specHash, summaryA.specHash, "an unchanged scene keeps the same deterministic spec hash");
    assert((await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getSummaries().length)) === 1, "summaries lists exactly one scene before extra mounts");

    const frameMarkup = await rpsFrame.evaluate(() => ({
      sceneCanvas: document.querySelectorAll(".gf-scene-canvas[data-fit='cover']").length,
      text: document.getElementById("root")?.innerText ?? "",
    }));
    assert(frameMarkup.sceneCanvas >= 1, "the view mounts SceneCanvas inside the sandboxed frame");
    assert(frameMarkup.text.includes("RPS BATTLE ROYALE") && frameMarkup.text.includes("waiting for joins"), "rps view renders the initial state");

    const shellPaint = await rpsPage.evaluate((selector) => {
      const backgrounds = {
        html: getComputedStyle(document.documentElement).backgroundColor,
        body: getComputedStyle(document.body).backgroundColor,
      };
      for (const id of ["goofs-scene-canvas", "goofs-view-root", "goofs-view-frame"]) {
        const element = document.getElementById(id);
        backgrounds[id] = element ? getComputedStyle(element).backgroundColor : "missing";
      }
      const visible = (element) => {
        const style = getComputedStyle(element);
        return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && element.getClientRects().length > 0;
      };
      return {
        backgrounds,
        text: document.body.innerText.trim(),
        runtimeBits: [...document.querySelectorAll(selector)].filter(visible).map((element) => element.id || String(element.className)),
      };
    }, RUNTIME_BIT_SELECTOR);
    for (const [layer, color] of Object.entries(shellPaint.backgrounds)) {
      assert(isTransparent(color), "the overlay shell layer " + layer + " is transparent (got " + color + ")");
    }
    assertEqual(shellPaint.text, "", "the shell adds no visible status text around the view");
    assertEqual(shellPaint.runtimeBits, [], "the shell adds no visible debug, status, placeholder, loading or error elements");

    const framePaint = await rpsFrame.evaluate((selector) => {
      const backgrounds = {
        html: getComputedStyle(document.documentElement).backgroundColor,
        body: getComputedStyle(document.body).backgroundColor,
        root: getComputedStyle(document.getElementById("root")).backgroundColor,
      };
      const visible = (element) => {
        const style = getComputedStyle(element);
        return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && element.getClientRects().length > 0;
      };
      return {
        backgrounds,
        runtimeBits: [...document.querySelectorAll(selector)].filter(visible).map((element) => element.id || String(element.className)),
      };
    }, RUNTIME_BIT_SELECTOR);
    for (const [layer, color] of Object.entries(framePaint.backgrounds)) {
      assert(isTransparent(color), "the sandboxed view layer " + layer + " is transparent (got " + color + ")");
    }
    assertEqual(framePaint.runtimeBits, [], "the view renders no visible debug, status, placeholder, loading or error elements");

    const shot = await readAlpha(browser, await rpsPage.screenshot({ omitBackground: true }));
    assert(shot.width > 0 && shot.height > 0, "the overlay screenshot has a viewport");
    assert(shot.maxAlpha > 0, "the overlay view draws visible content");
    assertEqual(shot.cornerMaxAlpha, 0, "the empty overlay corner keeps a fully transparent alpha");

    const fallbackPaint = await rpsFrame.evaluate(() => {
      const probe = (className, attributes = {}) => {
        const element = document.createElement("div");
        element.className = className;
        element.style.cssText = "width:10px;height:10px";
        for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
        document.body.appendChild(element);
        const style = getComputedStyle(element);
        const paint = { background: style.backgroundColor, border: style.borderTopWidth === "0px" ? "transparent" : style.borderTopColor };
        element.remove();
        return paint;
      };
      return {
        imagePlaceholder: probe("gf-image-placeholder"),
        webcamEmpty: probe("gf-webcam", { "data-empty": "1" }),
      };
    });
    for (const [name, paint] of Object.entries(fallbackPaint)) {
      assert(isTransparent(paint.background), "the " + name + " fallback paints no background (got " + paint.background + ")");
      assert(isTransparent(paint.border), "the " + name + " fallback paints no border (got " + paint.border + ")");
    }

    await desktop.rpc("instances.event", { instanceId: "rps", event: { type: "chat", user: "rocky", text: "!join rock 50 50" } });
    await desktop.rpc("instances.event", {
      instanceId: "rps",
      event: {
        type: "command",
        command: "join",
        user: "papery",
        raw: "!join paper 60 50",
        args: { kind: "paper", x: 60, y: 50 },
      },
    });
    const liveText = await waitFor(async () => {
      const text = await rpsFrame.evaluate(() => document.getElementById("root")?.innerText ?? "");
      return text.includes("battle live") && text.includes("Rock 1") && text.includes("Paper 1") ? text : null;
    }, { timeout: 6000, label: "rps view to render live state" });
    assert(liveText.includes("Round") && liveText.includes("2\nAlive"), "rps view updates from chat and command state");
    const revAfterJoin = await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getRev());
    assert(revAfterJoin >= 3, "overlay shell received the state revisions");

    const joinedSummary = await waitFor(() => rpsPage.evaluate(() => {
      const summary = window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale");
      if (!summary || summary.generation < 1 || summary.seq < 2 || summary.drawnCount < 2) return null;
      return summary;
    }), { timeout: 6000, label: "scene spec and batches to render joined units" });
    assertEqual(joinedSummary.sceneId, SCENE_ID, "the rendered scene carries the rps scene id");
    assert(joinedSummary.generation >= 1 && joinedSummary.seq >= 2, "the rendered scene received the host spec generation and batch sequence");
    assertEqual(joinedSummary.requestedCount, 2, "the scene summary reports both joined units");
    assertEqual(joinedSummary.visibleCount, 2, "the scene summary reports both visible units");
    assertEqual(joinedSummary.drawnCount, 2, "the scene summary draws both units");
    const joinedRepeat = await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale"));
    assertEqual(joinedRepeat.entityHash, joinedSummary.entityHash, "the joined scene entity hash is deterministic");
    assertEqual(joinedRepeat.specHash, joinedSummary.specHash, "the joined scene spec hash is deterministic");
    assertEqual(joinedRepeat.drawnCount, joinedSummary.drawnCount, "the joined scene draw count is stable");

    const healthAfterJoin = await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getHealth());
    const joinSceneErrors = sceneHealthErrors(healthAfterJoin);
    assertEqual(joinSceneErrors, [], "the overlay accepted the host scene spec and batches without contract errors");

    const tickBase = Date.now() + 1000;
    for (let step = 0; step < 3; step += 1) {
      await desktop.rpc("instances.event", {
        instanceId: "rps",
        atMs: tickBase + step * 100,
        event: { type: "tick" },
      });
    }
    const advancedSummary = await waitFor(() => rpsPage.evaluate(() => {
      const summary = window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale");
      if (!summary || summary.seq <= 2 || summary.drawnCount !== 1) return null;
      return summary;
    }), { timeout: 6000, label: "scene batch updates to reflect the elimination" });
    assertEqual(advancedSummary.requestedCount, 1, "the scene summary drops the eliminated unit");
    assertEqual(advancedSummary.visibleCount, 1, "the visible count follows the elimination");
    assertEqual(advancedSummary.drawnCount, 1, "the drawn count follows the elimination");
    assert(advancedSummary.entityHash !== joinedSummary.entityHash, "the entity hash changes when the arena changes");
    assertEqual(advancedSummary.specHash, joinedSummary.specHash, "the scene spec hash is stable across batches");
    const advancedRepeat = await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale"));
    assertEqual(advancedRepeat.entityHash, advancedSummary.entityHash, "the advanced scene entity hash is deterministic");
    assertEqual(advancedRepeat.seq, advancedSummary.seq, "the advanced scene sequence is stable");
    assertEqual(sceneHealthErrors(await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getHealth())), [], "scene batch updates produced no contract errors");

    await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.setQuality("low"));
    const fallbackSummary = await waitFor(() => rpsPage.evaluate(() => {
      const summary = window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale");
      return summary && summary.qualityTier === "low" ? summary : null;
    }), { timeout: 4000, label: "quality fallback tier to apply" });
    assertEqual(fallbackSummary.drawnCount, 1, "the low quality fallback keeps drawing the remaining unit");
    assertEqual(fallbackSummary.entityHash, advancedSummary.entityHash, "the quality fallback leaves the rendered entities stable");

    const contextLoss = await rpsPage.evaluate(() => {
      const canvas = document.getElementById("goofs-scene-canvas");
      const event = new Event("webglcontextlost", { cancelable: true });
      canvas.dispatchEvent(event);
      return {
        prevented: event.defaultPrevented,
        summary: window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale"),
        health: window.__GOOFS_OVERLAY__.getHealth(),
      };
    });
    assert(contextLoss.prevented === true, "the renderer claims the context-loss event");
    assert(contextLoss.summary.contextLosses >= 1, "context loss increments the summary counter");
    assert(contextLoss.health.some((event) => event.message.includes("context was lost")), "context loss is recorded in health");
    await rpsPage.evaluate(() => {
      const canvas = document.getElementById("goofs-scene-canvas");
      canvas.dispatchEvent(new Event("webglcontextrestored"));
    });
    const recovered = await waitFor(() => rpsPage.evaluate(() => {
      const summary = window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale");
      if (!summary || summary.recoveries < 1) return null;
      return { summary, backend: window.__GOOFS_OVERLAY__.getBackend(), health: window.__GOOFS_OVERLAY__.getHealth() };
    }), { timeout: 8000, label: "scene renderer context recovery" });
    assert(recovered.summary.contextLosses >= 1 && recovered.summary.recoveries >= 1, "context restore records a recovery");
    assertEqual(recovered.backend, "pixi-webgl2", "context restore recreates the PixiJS WebGL2 backend");
    assertEqual(recovered.summary.drawnCount, 1, "context restore redraws the current logic state");
    assertEqual(recovered.summary.entityHash, advancedSummary.entityHash, "context restore keeps the deterministic entity hash");
    assertEqual(recovered.summary.qualityTier, "low", "context restore keeps the fallback quality tier");
    assertEqual(sceneHealthErrors(recovered.health), [], "context restore produced no scene contract errors");

    const beforeReload = await rpsPage.evaluate(() => window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale"));
    assert(rpsErrors.length === 0, "rps overlay produced no page or console errors: " + rpsErrors.join("; "));

    await rpsPage.close();
    const reopened = await openOverlay(browser, rpsUrl);
    const replayedSummary = await waitFor(() => reopened.page.evaluate(() => {
      const summary = window.__GOOFS_OVERLAY__.getSummary("rps-battle-royale");
      if (!summary || summary.drawnCount !== 1 || summary.generation < 1 || summary.seq < 1) return null;
      return summary;
    }), { timeout: 8000, label: "scene replay after overlay reload" });
    assertEqual(replayedSummary.generation, beforeReload.generation, "reload replays the host scene generation");
    assertEqual(replayedSummary.seq, beforeReload.seq, "reload replays the latest host batch sequence");
    assertEqual(replayedSummary.requestedCount, 1, "reload replays the current requested entity count");
    assertEqual(replayedSummary.drawnCount, 1, "reload redraws the current logic state");
    assertEqual(replayedSummary.entityHash, beforeReload.entityHash, "reload replays the same deterministic entities");
    assertEqual(replayedSummary.specHash, beforeReload.specHash, "reload replays the same scene spec hash");
    const replayedText = await waitFor(async () => {
      const text = await reopened.frame.evaluate(() => document.getElementById("root")?.innerText ?? "");
      return text.includes("round over") && text.includes("Round") ? text : null;
    }, { timeout: 6000, label: "rps view state after reload" });
    assert(replayedText.includes("Paper 1"), "the reloaded view renders the replayed durable state");
    const reopenedHealth = await reopened.page.evaluate(() => window.__GOOFS_OVERLAY__.getHealth());
    assertEqual(sceneHealthErrors(reopenedHealth), [], "reload replay produced no scene contract errors");
    assert(reopenedHealth.some((event) => event.kind === "scene" && event.message.includes("scene backend is ")), "the reloaded shell initialises a scene backend");
    assert(reopened.errors.length === 0, "the reloaded rps overlay produced no page or console errors: " + reopened.errors.join("; "));

    const wsUrl = desktop.ready.url.replace(/^http/, "ws") + "/ws/obs/rps?key=" + rps.capability;
    const ws = await WsClient.connect(wsUrl);
    let runtimeSpecFingerprint = "";
    try {
      ws.send({ type: "hello", instanceId: "rps" });
      const stateFrame = await ws.next((message) => message && message.type === "state", 5000, "replayed state snapshot");
      assert(stateFrame.state && stateFrame.state.phase === "round-over", "the socket replay starts from the current durable state");
      const specFrame = await ws.next((message) => message && message.type === "scene.spec" && message.sceneId === SCENE_ID, 5000, "replayed scene spec");
      assertEqual(specFrame.generation, beforeReload.generation, "the replayed scene spec carries the host generation");
      assertEqual(specFrame.spec.sceneId, SCENE_ID, "the replayed scene spec uses the host contract shape");
      assert(typeof specFrame.spec.fingerprint === "string" && specFrame.spec.fingerprint.length > 0, "the replayed scene spec carries its fingerprint");
      runtimeSpecFingerprint = specFrame.spec.fingerprint;
      assert(Array.isArray(specFrame.spec.qualityTiers) && Array.isArray(specFrame.spec.initial), "the replayed scene spec carries tiers and initial commands");
      const batchFrame = await ws.next((message) => message && message.__binary === true && decodeBatchHeader(message.bytes).sceneId === SCENE_ID, 5000, "replayed scene batch");
      assert(batchFrame.bytes && !batchFrame.type, "a runtime scene batch arrives as a binary WebSocket frame");
      const header = decodeBatchHeader(batchFrame.bytes);
      assertEqual(header.magic, 0x42465347, "the replayed batch carries the GFSB magic");
      assertEqual(header.sceneId, SCENE_ID, "the binary batch carries its scene id in the GFSB header");
      assertEqual(header.generation, beforeReload.generation, "the replayed batch uses the host scene generation");
      assertEqual(header.seq, beforeReload.seq, "the replayed batch carries the latest frame sequence");
      assertEqual(header.flags & 1, 1, "the replayed batch is a full snapshot");
      assertEqual(header.opCount, 1, "the replayed batch carries one upsert operation");

      ws.send({ type: "scene.resync.request", sceneId: SCENE_ID });
      const resyncSpec = await ws.next((message) => message && message.type === "scene.spec" && message.sceneId === SCENE_ID, 5000, "resynced scene spec");
      const resyncBatch = await ws.next((message) => message && message.__binary === true && decodeBatchHeader(message.bytes).sceneId === SCENE_ID, 5000, "resynced scene batch");
      assertEqual(resyncSpec.generation, specFrame.generation, "the resync reports the current scene generation");
      assertEqual(resyncSpec.spec.fingerprint, specFrame.spec.fingerprint, "the resync reports the current scene spec");
      const resyncHeader = decodeBatchHeader(resyncBatch.bytes);
      assertEqual(resyncHeader.seq, header.seq, "the resync reports the current full snapshot batch");
      assertEqual(resyncHeader.payload, header.payload, "the resynchronised batch is the current full state frame");
    } finally {
      ws.close();
    }

    const genWs = await WsClient.connect(wsUrl);
    try {
      genWs.send({ _tag: "hello", ticket: rps.capability });
      const helloOk = await genWs.next((message) => message && message._tag === "hello.ok", 5000, "generated protocol hello");
      assertEqual(helloOk.instanceId, "rps", "the generated protocol hello names the instance");
      const genState = await genWs.next((message) => message && message._tag === "state.snapshot", 5000, "generated state snapshot");
      assertEqual(genState.publish.instanceId, "rps", "the generated state snapshot names the instance");
      assert(genState.publish.state && genState.publish.state.phase === "round-over", "the generated state snapshot replays durable state");
      const genSpec = await genWs.next((message) => message && message._tag === "scene.spec" && message.spec.sceneId === SCENE_ID, 5000, "generated scene spec");
      assertEqual(genSpec.spec.fingerprint, runtimeSpecFingerprint, "the generated scene spec replays the current spec");
      const genBatch = await genWs.next((message) => message && message._tag === "scene.batch" && message.batch.sceneId === SCENE_ID, 5000, "generated scene batch header");
      assertEqual(genBatch.batch.op, "upsert", "the generated scene batch header names the first operation");
      assertEqual(genBatch.batch.count, 1, "the generated scene batch header carries the entity count");
      assert(genBatch.batch.stride >= 8 && genBatch.batch.stride <= 64, "the generated scene batch header carries a bounded row stride");
      assert(Array.isArray(genBatch.batch.attributes) && genBatch.batch.attributes.includes("x") && genBatch.batch.attributes.includes("rgba"), "the generated scene batch header lists the column attributes");
      assert(genBatch.batch.byteLength > 64 && genBatch.batch.frame >= 0, "the generated scene batch header carries its byte length and frame");
      const genPayload = await genWs.next((message) => message && message.__binary === true, 5000, "generated scene batch payload");
      assertEqual(genPayload.bytes.length, genBatch.batch.byteLength, "the generated binary payload matches its header byte length");
      const genHeader = decodeBatchHeader(genPayload.bytes);
      assertEqual(genHeader.sceneId, SCENE_ID, "the generated binary payload is the GFSB scene batch");
      assertEqual(genHeader.generation, beforeReload.generation, "the generated binary payload keeps the host scene generation");
      assertEqual(genHeader.seq, beforeReload.seq, "the generated binary payload keeps the latest frame sequence");
    } finally {
      genWs.close();
    }

    const goalSource = join(repoRoot, "e2e", "fixtures", "sub-goal-tracker");
    const goalDest = join(desktop.profile, "workspace", "goofs", "sub-goal-tracker");
    mkdirSync(goalDest, { recursive: true });
    cpSync(goalSource, goalDest, { recursive: true });
    const goalValidation = await desktop.rpc("goofs.validate", { goofId: "sub-goal-tracker" });
    assert(goalValidation.ok === true, "the goal fixture validates");
    const sg = await desktop.rpc("instances.create", { goofId: "sub-goal-tracker", id: "sg" });
    await desktop.rpc("instances.start", { instanceId: "sg" });
    await desktop.rpc("instances.controls.set", { instanceId: "sg", controlId: "goal", value: 1 });
    const emitted = await desktop.rpc("twitch.emit", { kind: "subscription", user: "ana" });
    assert(emitted.instances.includes("sg"), "twitch subscription reaches the sub-goal instance");
    const sgState = await desktop.rpc("instances.state", { instanceId: "sg" });
    assert(sgState.state.celebration === 1 && sgState.state.milestones === 1, "the goal clears and triggers the celebration state");
    const { page: sgPage, frame: sgFrame, errors: sgErrors } = await openOverlay(browser, desktop.ready.url + "/obs/sg?key=" + sg.capability);
    const sgView = await sgFrame.evaluate(() => ({
      text: document.getElementById("root")?.innerText ?? "",
      particles: document.querySelectorAll(".gf-confetti .gf-particle").length,
      preset: document.querySelector(".gf-confetti")?.getAttribute("data-preset") ?? "",
    }));
    assert(sgView.text.includes("SUB GOAL") && sgView.text.includes("1"), "sub goal view renders updated state");
    assert(sgView.particles === 240 && sgView.preset === "confetti", "Confetti visual effect renders its seeded particle count");
    await desktop.rpc("instances.controls.set", { instanceId: "sg", controlId: "goal", value: 100 });
    const cheer = await desktop.rpc("twitch.emit", { kind: "cheer", user: "bo" });
    assertEqual(cheer.payload.amount, 500, "the synthetic cheer adds five points to the subscription");
    const sgText = await waitFor(async () => {
      const text = await sgFrame.evaluate(() => document.getElementById("root")?.innerText ?? "");
      return text.includes("Points 6") ? text : null;
    }, { timeout: 6000, label: "sub goal view update" });
    assert(sgText.includes("Points 6"), "sub goal view re-renders after a second event");
    const sgParticles = await sgFrame.evaluate(() => document.querySelectorAll(".gf-confetti .gf-particle").length);
    assert(sgParticles === 240, "Confetti stays deterministic across state updates");
    const sgConfig = await sgPage.evaluate(() => JSON.parse(document.getElementById("goofs-overlay-config")?.textContent ?? "{}"));
    assert(Array.isArray(sgConfig.audioCues) && sgConfig.audioCues.includes("celebration"), "the overlay boot config lists the goof audio cue");
    assert(sgConfig.assets && sgConfig.assets.celebration && sgConfig.assets.celebration.mime === "audio/wav", "the overlay boot config lists the manifest audio asset");
    assert(sgConfig.assets.celebration.sha256 && sgConfig.assets.celebration.url.includes(sgConfig.assets.celebration.sha256), "the audio asset URL carries its content hash");
    const sgAssetResponse = await fetch(desktop.ready.url + sgConfig.assets.celebration.url);
    assertEqual(sgAssetResponse.status, 200, "the overlay asset URL serves the goof asset");
    assert((sgAssetResponse.headers.get("content-type") || "").startsWith("audio/wav"), "the served audio asset has its media type");
    const sgAssetBytes = Buffer.from(await sgAssetResponse.arrayBuffer());
    assert(sgAssetBytes.length > 44 && sgAssetBytes.subarray(0, 4).toString("utf8") === "RIFF", "the served audio asset is the WAV file from the goof");
    const hostAudioBefore = await sgPage.evaluate(() => window.__GOOFS_OVERLAY__.getAudioEvents().filter((event) => event.type === "play" && event.cue === "celebration" && event.ok === true).length);
    await desktop.rpc("instances.controls.set", { instanceId: "sg", controlId: "goal", value: 1 });
    const hostAudioEvent = await desktop.rpc("twitch.emit", { kind: "subscription", user: "dee" });
    assert(hostAudioEvent.instances.includes("sg"), "the twitch event reaches the audio cue instance");
    const hostAudioAfter = await waitFor(async () => {
      const count = await sgPage.evaluate(() => window.__GOOFS_OVERLAY__.getAudioEvents().filter((event) => event.type === "play" && event.cue === "celebration" && event.ok === true).length);
      return count > hostAudioBefore ? count : null;
    }, { timeout: 8000, label: "the logic audio.play effect to play on the overlay" });
    assert(hostAudioAfter > hostAudioBefore, "a logic audio.play cue plays through the overlay shell");
    assert(sgErrors.length === 0, "sub-goal overlay produced no page or console errors: " + sgErrors.join("; "));
    assert(sg.id === "sg" && sg.status === "stopped", "sub-goal instance record is stable");

    const audioSource = join(repoRoot, "e2e", "fixtures", "audio-cue");
    const audioDest = join(desktop.profile, "workspace", "goofs", "audio-cue");
    mkdirSync(audioDest, { recursive: true });
    cpSync(audioSource, audioDest, { recursive: true });
    const audioValidation = await desktop.rpc("goofs.validate", { goofId: "audio-cue" });
    assert(audioValidation.ok === true, "the audio-cue fixture validates");
    const audioInstance = await desktop.rpc("instances.create", { goofId: "audio-cue", id: "ac" });
    await desktop.rpc("instances.start", { instanceId: "ac" });
    const { page: acPage, frame: acFrame, errors: acErrors } = await openOverlay(browser, desktop.ready.url + "/obs/ac?key=" + audioInstance.capability);
    const acConfig = await acPage.evaluate(() => JSON.parse(document.getElementById("goofs-overlay-config")?.textContent ?? "{}"));
    assert(Array.isArray(acConfig.audioCues) && acConfig.audioCues.includes("chime"), "a view audio cue is allowlisted from its assets");
    assert(acConfig.assets && acConfig.assets.chime && acConfig.assets.chime.mime === "audio/wav", "a view audio asset is staged in the boot config");
    const acAssetResponse = await fetch(desktop.ready.url + acConfig.assets.chime.url);
    assertEqual(acAssetResponse.status, 200, "the fixture audio asset URL serves bytes");
    const acAssetBytes = Buffer.from(await acAssetResponse.arrayBuffer());
    assert(acAssetBytes.length > 44 && acAssetBytes.subarray(0, 4).toString("utf8") === "RIFF", "the fixture audio asset is served as WAV");
    const acCue = await waitFor(() => acPage.evaluate(() => {
      const events = window.__GOOFS_OVERLAY__ && window.__GOOFS_OVERLAY__.getAudioEvents();
      return Array.isArray(events) ? events.find((event) => event.type === "play" && event.cue === "chime" && event.ok === true) ?? null : null;
    }), { timeout: 8000, label: "the fixture view cue to play" });
    assertEqual(acCue.code, "played", "a view audio request plays the asset from the host catalog");
    const acText = await acFrame.evaluate(() => document.getElementById("root")?.innerText ?? "");
    assert(acText.includes("Audio cue 0"), "the audio-cue view renders its state");
    assertEqual(await acPage.evaluate(() => window.__GOOFS_OVERLAY__.getBackend()), null,
      "a DOM-only overlay avoids loading a GPU backend");
    const idleRequests = await acPage.evaluate(async () => {
      const request = window.requestAnimationFrame;
      let requests = 0;
      window.requestAnimationFrame = callback => {
        requests++;
        return request.call(window, callback);
      };
      try {
        for (let i = 0; i < 4; i++) await new Promise(resolve => request.call(window, resolve));
        return requests;
      } finally {
        window.requestAnimationFrame = request;
      }
    });
    assertEqual(idleRequests, 0, "a DOM-only overlay leaves the scene canvas idle");
    assert(acErrors.length === 0, "the audio-cue overlay produced no page or console errors: " + acErrors.join("; "));
    await acPage.close();

    await reopened.page.close();
    await sgPage.close();

    const profile = desktop.profile;
    await browser.close();
    browser = null;
    await desktop.close({ keepProfile: true });
    writeFileSync(join(profile, "workspace", "goofs", "audio-cue", "assets", "chime.wav"), Buffer.from("changed after shutdown"));
    desktop = await startDesktop({ profile });
    browser = await launchBrowser();
    const restarted = await desktop.rpc("instances.get", { instanceId: "ac" });
    const { page: restartPage, frame: restartFrame, errors: restartErrors } = await openOverlay(browser, desktop.ready.url + "/obs/ac?key=" + restarted.capability);
    const restartText = await restartFrame.evaluate(() => document.getElementById("root")?.innerText ?? "");
    assert(restartText.includes("Audio cue"), "a running overlay view still mounts after an app restart");
    const restartConfig = await restartPage.evaluate(() => JSON.parse(document.getElementById("goofs-overlay-config")?.textContent ?? "{}"));
    assert(restartConfig.assets && restartConfig.assets.chime && restartConfig.assets.chime.url, "the restarted overlay config still lists the chime asset");
    assert(restartConfig.assets.chime.mime === acConfig.assets.chime.mime && restartConfig.assets.chime.sha256 === acConfig.assets.chime.sha256, "the restarted overlay keeps the pinned chime identity");
    const restartAssetResponse = await fetch(desktop.ready.url + restartConfig.assets.chime.url);
    assertEqual(restartAssetResponse.status, 200, "the restarted chime asset URL serves bytes");
    const restartAssetBytes = Buffer.from(await restartAssetResponse.arrayBuffer());
    assert(restartAssetBytes.equals(acAssetBytes), "the restarted chime asset serves the pinned bytes after a workspace change");
    const restartPlayback = await waitFor(() => restartPage.evaluate(() => {
      const events = window.__GOOFS_OVERLAY__ && window.__GOOFS_OVERLAY__.getAudioEvents();
      return Array.isArray(events) ? events.find((event) => event.type === "play" && event.cue === "chime" && event.ok === true) ?? null : null;
    }), { timeout: 8000, label: "the fixture view cue to play after restart" });
    assertEqual(restartPlayback.code, "played", "the restarted chime asset plays successfully");
    assert(restartErrors.length === 0, "the restarted overlay produced no page or console errors: " + restartErrors.join("; "));
    await restartPage.close();
  } finally {
    if (browser) await browser.close();
    await desktop.close();
  }
}

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDesktop } from "../lib/desktop.mjs";
import { startFakeObs } from "../lib/fake-services.mjs";
import { assert, assertEqual, assertFieldCentered, expectRpcError, freePort, waitFor } from "../lib/util.mjs";

const WRITE_REQUESTS = ["CreateInput", "SetSceneItemTransform", "SetSceneItemIndex", "SetSceneItemEnabled"];

export default async function run() {
  const port = await freePort();
  let obs;
  const startObs = () => startFakeObs({
    port,
    password: "placement-secret",
    scenes: ["Scene", "Break", ...Array.from({ length: 42 }, (_, i) => `Studio ${i}`)],
    inputs: ["Microphone", "Desktop", "Webcam"],
    sceneItems: {
      Scene: [
        {
          sceneItemId: 1,
          sceneItemIndex: 0,
          sourceName: "Webcam",
          inputKind: "video_capture_device",
          sceneItemEnabled: true,
          sceneItemTransform: {
            positionX: 100,
            positionY: 100,
            sourceWidth: 640,
            sourceHeight: 360,
            width: 640,
            height: 360,
          },
        },
        {
          sceneItemId: 2,
          sceneItemIndex: 1,
          sourceName: "Chat",
          inputKind: "text_gdiplus_v2",
          sceneItemEnabled: true,
          sceneItemTransform: {
            positionX: 0,
            positionY: 720,
            sourceWidth: 800,
            sourceHeight: 200,
            width: 800,
            height: 200,
          },
        },
      ],
      Break: [],
      "Studio 41": Array.from({length: 40}, (_, i) => ({
        sceneItemId: 10+i, sourceName: "Camera "+i, sceneItemIndex:i, sceneItemEnabled:true,
        sceneItemTransform:{positionX:0,positionY:0,width:400,height:300},
      })),
    },
  });
  const obsConfigDir = mkdtempSync(join(tmpdir(), "goofs-obs-placement-config-"));
  mkdirSync(join(obsConfigDir, "plugin_config", "obs-websocket"), { recursive: true });
  writeFileSync(join(obsConfigDir, "plugin_config", "obs-websocket", "config.json"), JSON.stringify({
    first_load: false,
    server_enabled: true,
    server_port: port,
    alerts_enabled: false,
    auth_required: true,
    server_password: "placement-secret",
  }));
  const profile = mkdtempSync(join(tmpdir(), "goofs-obs-placement-"));
  const home = join(profile, "home");
  mkdirSync(home, { recursive: true });
  const desktop = await startDesktop({
    testMode: false,
    profile,
    port: await freePort(),
    env: {
      HOME: home,
      GOOFS_SERVER_URL: "http://127.0.0.1:1",
      GOOFS_WORKSPACE: join(profile, "workspace"),
      GOOFS_FILE_SECRETS: "1",
      GOOFS_OBS_CONFIG_DIR: obsConfigDir,
      GOOFS_OBS_RUNNING: "1",
    },
  });
  try {
    const {capability} = await desktop.rpc("instances.create", {
      goofId: "chat-chaos-meter", id: "placement-meter", name: "Placement Meter",
    });
    await desktop.rpc("instances.start", { instanceId: "placement-meter" });
    const overlayUrl = desktop.ready.url + "/obs/placement-meter?key=" + capability;
    const writes = () => obs.requests.filter(r => WRITE_REQUESTS.includes(r.requestType));
    const read = await desktop.rpc("obs.read", { request: "CreateInput" });
    assert(read.state && read.value === undefined, "generic OBS reads cannot create inputs");
    await expectRpcError(desktop.rpc("obs.read", {
      request: "SetSceneItemEnabled", data: { sceneName: "Scene", sceneItemId: 1, sceneItemEnabled: false },
    }), "obs_write_not_allowed");

    await desktop.rpc("ui.start");
    const until = (predicate, label) => waitFor(predicate, { timeout: 8000, interval: 100, label });
    const screen = (predicate, label) => until(async () => {
      const snap = await desktop.rpc("ui.snapshot", { waitMs: 120 });
      return predicate(snap) ? snap : null;
    }, label);
    const button = (snap, name) => snap.elements.some(e => e.role === "button" && e.name === name);
    const click = async name => {
      const snap = await screen(s => button(s, name), "pick " + name);
      await desktop.rpc("ui.click", {target: "path:" + snap.elements.find(e => e.role === "button" && e.name === name).path});
    };
    const choose = async () => {
      await click("Place overlay");
      await click("Scene");
      await screen(s => s.texts.includes("Whole scene · 1920 × 1080 px") && button(s, "Add to OBS"), "scene defaults to full canvas");
      await click("Match a source");
      await click("Webcam");
      return screen(s => s.texts.some(t => t.startsWith("Webcam · ")) && button(s, "Add to OBS"), "preview ready");
    };
    await click("Placement Meter");
    const studio = await screen(s => s.screen === "Goof Studio" && button(s, "Place overlay"), "Studio");
    assert(!button(studio, "Add to OBS"), "a preview is required before placement");
    assert(!(await desktop.rpc("obs.status")).online, "Studio started before OBS");
    obs = await startObs();
    const online = async () => (await desktop.rpc("obs.status")).online;
    await until(online, "connect automatically when OBS starts independently");
    assertEqual(writes().length, 0, "automatic connection leaves OBS unchanged");
    await obs.close();
    await until(async () => !(await online()), "notice OBS exited");
    obs = await startObs();
    await until(online, "reconnect automatically after an OBS restart");
    await screen(s => s.obsConnected, "Studio shows the recovered connection");
    await obs.close();
    await screen(s => !s.obsConnected, "Studio notices OBS closed without user interaction");
    await click("Place overlay");
    await screen(s => JSON.stringify(s).includes("Wait for OBS to finish starting") &&
      !s.pending.some(key => key.startsWith("placement:")), "explain how to retry while OBS is starting");
    await click("Cancel");
    obs = await startObs();
    const preview = await choose();
    assert(await online(), "the picker uses the recovered connection");
    assert(preview.texts.includes("Webcam · 640 × 360 px at (100, 100)"), "preview reports the source bounds");
    assertEqual(writes().length, 0, "selection and preview are read-only");

    const mode = writeMode => desktop.rpc("obs.setWriteMode", {instanceId:"placement-meter", writeMode});
    await mode("ReadOnly");
    await click("Add to OBS");
    await screen(s => JSON.stringify(s).includes("OBS is read-only"), "explain read-only refusal");
    assertEqual(writes().length, 0, "read-only mode blocks the explicit action");
    await mode("Confirm");
    await screen(s => !s.pending.some(key => key.startsWith("placement:")), "the refused action unlocks");
    await click("Add to OBS");
    const following = () => screen(s => button(s, "Stop following"), "tracking active");
    await following();
    const [create] = writes();
    assertEqual(create.requestType, "CreateInput", "placement creates the input first");
    assertEqual(create.data.sceneName, "Scene", "only the selected scene is changed");
    assertEqual(create.data.inputKind, "browser_source", "placement uses a Browser Source");
    assertEqual(create.data.sceneItemEnabled, false, "the input stays hidden during setup");
    assert(create.data.inputSettings.url === overlayUrl, "OBS receives the exact instance URL");
    const browser = obs.state.sceneItems.get("Scene").find(item => item.sourceName === create.data.inputName);
    const webcam = obs.findSceneItem("Scene", 1);
    const rect = () => {
      const t = browser.sceneItemTransform;
      return [t.positionX, t.positionY, t.boundsWidth, t.boundsHeight];
    };
    assertEqual(browser.sceneItemIndex, webcam.sceneItemIndex + 1, "the browser sits directly above the camera");
    assertEqual(browser.sceneItemTransform.boundsType, "OBS_BOUNDS_STRETCH", "stretch to match the camera");
    assertEqual(rect(), [100, 100, 640, 360], "initial geometry");
    assert(browser.sceneItemEnabled, "the placed browser is visible");
    const ops = obs.requests.map(r => r.requestType);
    const transform = ops.indexOf("SetSceneItemTransform");
    const enable = ops.indexOf("SetSceneItemEnabled");
    assert(transform > 0 && enable > transform && ops.slice(transform+1, enable).includes("GetSceneItemList"),
      "the host reads placement back before showing the overlay");

    obs.updateSceneItem("Scene", 1, {}, { positionX: 700, positionY: 445, alignment: 0, width: 800, height: 450 });
    await until(() => rect()[2] === 800, "resize");
    assertEqual(rect(), [300, 220, 800, 450], "follow movement and respect a centered anchor");
    obs.updateSceneItem("Scene", 1, {sceneItemEnabled:false});
    await until(() => !browser.sceneItemEnabled, "hide with webcam");
    await click("Stop following");
    await screen(s => !button(s, "Stop following"), "stop tracking");
    const stoppedAt = writes().length;
    obs.updateSceneItem("Scene", 1, {sceneItemEnabled:true}, {positionX: 800});
    await new Promise(resolve => setTimeout(resolve, 2600));
    assertEqual(writes().length, stoppedAt, "no updates after stopping");
    await choose();
    await click("Add to OBS");
    await following();
    assertEqual(writes().filter(r => r.requestType === "CreateInput").length, 1, "reattach without duplicating");
    assert(browser.sceneItemEnabled, "the existing browser follows again");
    webcam.sourceUuid = "replacement";
    await until(() => !browser.sceneItemEnabled, "hide if OBS reuses the camera item ID");
    await screen(s => !button(s, "Stop following") && !button(s, "Add to OBS"), "discard the removed camera preview");
    const beforeRetry = writes().length;
    await choose();
    obs.updateSceneItem("Scene", 1, {}, { positionX: 900 });
    await click("Add to OBS");
    await screen(s => JSON.stringify(s).includes("source moved"), "refuse stale geometry");
    obs.updateSceneItem("Scene", 1, {}, { rotation: 30 });
    await click("Match a source");
    await click("Webcam");
    await screen(s => !button(s, "Add to OBS") && JSON.stringify(s).includes("manual placement"), "rotated camera fallback");
    assertEqual(writes().length, beforeRetry, "stale and unsupported previews never change OBS");
    assert(writes().slice(1).every(r => r.data.sceneItemId === browser.sceneItemId), "only the overlay was edited");
    await click("Whole scene");
    await screen(s => button(s, "Add to OBS"), "preview entire canvas");
    assertEqual(writes().length, beforeRetry, "whole-scene preview is read-only");
    obs.state.video.baseWidth = 1600;
    await click("Add to OBS");
    await screen(s => JSON.stringify(s).includes("canvas changed") && !s.pending.some(k => k.startsWith("placement:")), "refuse stale canvas");
    assertEqual(writes().length, beforeRetry, "stale canvas never writes");
    await click("Whole scene");
    await screen(s => s.texts.includes("Whole scene · 1600 × 1080 px"), "use current base dimensions");
    await click("Add to OBS");
    await following();
    assertEqual(rect(), [0,0,1600,1080], "the existing browser fills the base canvas");
    obs.state.video.baseWidth = 1920;
    await until(() => rect()[2] === 1920, "follow canvas resize");
    assertEqual(browser.sceneItemIndex, 2, "above all sources");
    await click("Stop following");
    await click("Place overlay");
    const search = async value => desktop.rpc("ui.setInput", {key:"placement.search", value});
    await screen(s => button(s, "Scene"), "scene list");
    await search("studio 41");
    await assertFieldCentered(desktop, "placement.search");
    await screen(s => button(s, "Studio 41") && !button(s, "Scene"), "filter scenes");
    await click("Studio 41");
    await screen(s => button(s, "Whole scene"), "source list");
    await click("Match a source");
    await search("camera 39");
    await screen(s => button(s,"Camera 39") && !button(s,"Camera 1"), "filter sources");
    await click("Studio 41");
    await click("Break");
    await click("Add to OBS");
    await following();
    assert(obs.state.sceneItems.get("Break")[0].sceneItemEnabled, "empty scene accepts a whole-scene overlay");
  } finally {
    await desktop.close();
    await obs?.close();
    rmSync(obsConfigDir, { recursive: true, force: true });
  }
}

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { WsClient } from "../lib/ws.mjs";
import { startFakeObs, startFakeTwitch } from "../lib/fake-services.mjs";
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
  const desktopPort = await freePort();
  let reject = "";
  let delayOffline = false;
  let waiting = false;
  const release = Promise.withResolvers();
  const twitch = await startFakeTwitch({
    scopes: "user:read:chat",
    async allowSubscription(type) {
      if (delayOffline && type === "stream.offline") {
        waiting = true;
        await release.promise;
      }
      return type !== reject;
    },
  });
  const desktop = await startDesktop({
    testMode: false,
    profile,
    port: desktopPort,
    env: {
      HOME: home,
      GOOFS_SERVER_URL: "http://127.0.0.1:1",
      GOOFS_WORKSPACE: join(profile, "workspace"),
      GOOFS_FILE_SECRETS: "1",
      GOOFS_OBS_CONFIG_DIR: obsConfigDir,
      GOOFS_OBS_RUNNING: "1",
      GOOFS_TWITCH_CLIENT_ID: twitch.clientId,
      GOOFS_TWITCH_OAUTH_URL: twitch.oauthUrl,
      GOOFS_TWITCH_HELIX_URL: twitch.helixUrl,
      GOOFS_TWITCH_EVENTSUB_URL: twitch.eventSubUrl,
    },
  }).catch(async error => {
    await twitch.close();
    throw error;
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
    const reviewScene = async () => {
      const unverified = await screen(s => s.texts.includes("Check scene in OBS") && button(s, "Overlay setup"), "unverified source");
      assert(!button(unverified, "Place overlay"), "check for the existing source before offering another");
      await click("Overlay setup");
    };
    const choose = async (action = "Place overlay") => {
      await click(action);
      await click("Scene");
      await screen(s => s.texts.includes("Whole scene · 1920 × 1080 px") && button(s, "Add to OBS"), "scene defaults to full canvas");
      await click("Match a source");
      await click("Webcam");
      return screen(s => s.texts.some(t => t.startsWith("Webcam · ")) && button(s, "Add to OBS"), "preview ready");
    };
    await click("Placement Meter");
    const studio = await screen(s => s.screen === "Goof Studio" && button(s, "Place overlay"), "Studio");
    assert(!studio.twitchConnected && studio.texts.some(t => t.includes("Manual only")) &&
      studio.texts.includes("Viewers can’t trigger this goof on Twitch."), "a disconnected chat meter explains the limitation");
    assert(studio.texts.includes("OBS is offline") && button(studio, "Connect OBS"),
      "a running overlay goof can connect to OBS separately");
    assert(!button(studio, "Add to OBS"), "a preview is required before placement");
    assert(!(await desktop.rpc("obs.status")).online, "Studio started before OBS");
    const html = await (await fetch(overlayUrl)).text();
    const boot = JSON.parse(html.match(/id="goofs-overlay-config">([^<]+)<\/script>/)[1]);
    const listener = await WsClient.connect(boot.wsUrl, 5000);
    try {
      await screen(s => s.texts.includes("Check scene in OBS") && !button(s, "Place overlay") &&
        !button(s, "Stop following"), "a connected browser alone cannot confirm a scene");
    } finally {
      listener.close();
    }
    await screen(s => button(s, "Place overlay"), "a closed browser is no longer evidence of manual setup");
    obs = await startObs();
    const online = async () => (await desktop.rpc("obs.status")).online;
    await until(online, "connect automatically when OBS starts independently");
    assertEqual(writes().length, 0, "automatic connection leaves OBS unchanged");
    await obs.close();
    await until(async () => !(await online()), "notice OBS exited");
    obs = await startObs();
    await until(online, "reconnect automatically after an OBS restart");
    await screen(s => s.obsConnected && s.texts.includes("OBS connected") && !button(s, "Connect OBS"), "Studio shows the recovered connection");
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
    await click("Cancel");
    await screen(s => s.texts.includes("Couldn’t add overlay") && s.texts.some(t => t.includes("OBS is read-only")) &&
      button(s, "Try again"), "the failed addition stays actionable outside the picker");
    await mode("Confirm");
    await choose("Try again");
    assertEqual(writes().length, 0, "retry waits for confirmation");
    await click("Add to OBS");
    const following = () => screen(s => button(s, "Stop following"), "tracking active");
    const placed = await following();
    assert(placed.texts.includes("Placed in Scene") && !placed.texts.includes("Couldn’t add overlay"), "confirmed scene replaces the failure");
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
    await reviewScene();
    await choose();
    await click("Add to OBS");
    await following();
    assertEqual(writes().filter(r => r.requestType === "CreateInput").length, 1, "reattach without duplicating");
    assert(browser.sceneItemEnabled, "the existing browser follows again");
    webcam.sourceUuid = "replacement";
    await until(() => !browser.sceneItemEnabled, "hide if OBS reuses the camera item ID");
    await screen(s => !button(s, "Stop following") && !button(s, "Add to OBS"), "discard the removed camera preview");
    const beforeRetry = writes().length;
    await reviewScene();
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
    await reviewScene();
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

    const authorize = async (...scopes) => {
      await desktop.rpc("twitch.connect", {
        clientId: twitch.clientId, identity: "default", token: twitch.accessToken, scopes,
      });
      return screen(s => s.twitchConnected && s.twitchScopes.length === scopes.length &&
        scopes.every(scope => s.twitchScopes.includes(scope)), "Twitch access: " + scopes.join(", "));
    };
    await authorize("bits:read");
    const partial = await screen(s => s.twitchConnected && button(s, "Stop following") &&
      s.texts.includes("Twitch needs access") && button(s, "Reconnect Twitch"), "placed overlay with Twitch connected but no chat access");
    assertEqual(partial.twitchScopes, ["bits:read"], "the active connection has Bits access, not an empty scope list");
    assert(partial.texts.some(t => t.includes("Manual only")) &&
      partial.texts.includes("Viewers can’t trigger this goof on Twitch."), "bits access alone cannot run a chat command");
    assert(!partial.texts.includes("How viewers play") && partial.texts.includes("Configured triggers") &&
      partial.texts.some(t => t.includes("!chaos")) && button(partial, "Copy instructions"),
      "the chat command remains copyable as configuration, not as a ready viewer trigger");
    await click("Live options");
    const options = await screen(s => button(s, "Copy viewer instructions"), "copy the running configuration");
    assert(options.texts.includes("Configured triggers only. Check Twitch access before sharing.") &&
      options.elements.some(e => e.name === "Copy viewer instructions" && e.description?.includes("!chaos") && !e.disabled),
      "Live options distinguish the configured command from available Twitch inputs");
    await desktop.rpc("ui.stop");
    await desktop.rpc("instances.stop", { instanceId: "placement-meter" });

    const noGraphics = (goofId) => {
      const dir = join(profile, "workspace", "goofs", goofId);
      cpSync(join(repoRoot, "e2e", "fixtures", goofId), dir, { recursive: true });
      writeFileSync(join(dir, "view.tsx"), "export default function View() { return null; }\n");
      return dir;
    };
    for (const id of ["tts-audio", "sub-goal-tracker"]) {
      noGraphics(id);
      assert((await desktop.rpc("goofs.validate", { goofId: id })).ok, id + " validates without graphics");
      await desktop.rpc("instances.create", { goofId: id, id, name: "Sound only" });
      await desktop.rpc("instances.start", { instanceId: id });
      await desktop.rpc("ui.start");
      await click("Sound only");
      await screen(s => button(s, "Place overlay") && s.texts.includes("Viewers hear this goof through an OBS Browser Source."), id + " needs a source");
      await click("Live options");
      await click("Set up OBS manually");
      await click("Copy URL");
      await reviewScene();
      await click("Place overlay");
      await click("Scene");
      await screen(s => button(s, "Add to OBS"), id + " has automatic placement too");
      await click("Cancel");
      await desktop.rpc("ui.stop");
      await desktop.rpc("instances.stop", { instanceId: id });
    }

    const goofId = "chat-identity";
    const chatDir = noGraphics(goofId);
    const scenario = join(chatDir, "logic.test.ts");
    writeFileSync(scenario, readFileSync(scenario, "utf8").replace('"hello"', '"private-example"'));
    assert((await desktop.rpc("goofs.validate", { goofId })).ok, "chat without an explicit read grant validates");
    await desktop.rpc("instances.create", { goofId, id: "automatic-chat", name: "Automatic chat" });
    await desktop.rpc("instances.start", { instanceId: "automatic-chat" });
    await desktop.rpc("ui.start");
    await click("Automatic chat");
    const automatic = await screen(s => s.focus.instanceId === "automatic-chat" && s.texts.includes("Live controls"), "chat-only goof");
    assert(!button(automatic, "Place overlay") && !automatic.texts.includes("OBS overlay"), "chat alone uses no Browser Source");
    assert(button(automatic, "Reconnect Twitch") && !automatic.texts.includes("Ready for Twitch inputs.") &&
      !automatic.texts.some(t => t.includes("Manual only")), "chat still needs permission and there are no manual controls to promise");
    assert(!automatic.texts.some(t => t.includes("private-example")), "a hidden example still needs chat access");
    await click("Live options");
    const chatOptions = await screen(s => button(s, "Permissions"), "chat-only options");
    assert(!button(chatOptions, "Set up OBS manually") && !button(chatOptions, "Open overlay in browser"),
      "chat-only options omit the browser source");
    await desktop.rpc("ui.key", { key: "Escape" });
    reject = "channel.chat.message";
    const rejected = await authorize("user:read:chat");
    assert(rejected.texts.includes("Check Twitch events") && button(rejected, "Reconnect Twitch") &&
      !rejected.texts.includes("Ready for Twitch inputs."), "a scope cannot stand in for a failed subscription");
    reject = "";
    await authorize("bits:read");
    const start = twitch.subscriptions.length;
    await desktop.rpc("twitch.connect", {
      clientId: twitch.clientId, identity: "default",
      token: { access_token: twitch.accessToken, refresh_token: "fixture", scopes: ["bits:read"], expires_at: 0 },
    });
    const chat = await screen(s => s.twitchConnected && s.twitchScopes.includes("user:read:chat"), "refreshed Twitch scopes");
    const types = twitch.subscriptions.slice(start).map(t => t.type);
    assert(types.includes("channel.chat.message") && !types.includes("channel.cheer"), "subscribe after refreshing the token");
    assert(chat.texts.includes("Ready for Twitch inputs.") && !button(chat, "Reconnect Twitch"),
      "chat alone is enough for the chat-only goof");
    await click("Stop live goof");
    await screen(s => button(s, "Resume goof"), "automatic goof has no manual resume");
    await click("Library");
    await click("Open Tomato Throw");
    await screen(s => button(s, "Save & rehearse"), "Tomato Throw setup");
    await click("Save & rehearse");
    await screen(s => s.rehearsal?.goofId === "tomato-throw", "rehearsing the default triggers");
    await click("Live");
    await screen(s => button(s, "Start goof") && button(s, "Reconnect Twitch"), "chat works without Channel Points");
    const points = await authorize("channel:read:redemptions");
    assert(button(points, "Start goof") && button(points, "Reconnect Twitch"), "Channel Points work without chat");
    const defaults = await authorize("channel:read:redemptions", "user:read:chat");
    assert(defaults.texts.includes("OBS connected") && !defaults.texts.includes("OBS overlay") && !button(defaults, "How to place it"),
      "before starting, only the connection can be set up");
    assert(defaults.texts.includes("Ready for Twitch inputs.") && !button(defaults, "Reconnect Twitch"),
      "disabled Cheers and unrelated events require no extra access");
    await authorize("bits:read");
    await screen(s => button(s, "Start with manual controls"), "Bits are available but the Cheer trigger is off");
    const toggleCheers = async () => {
      await click("Configure");
      await screen(s => s.elements.some(e => e.key === "edit-trigger:cheer"), "Cheer trigger");
      await desktop.rpc("ui.click", { target: "key:edit-trigger:cheer" });
      await desktop.rpc("ui.click", { target: "key:enable-trigger:cheer" });
      await click("Save changes");
    };
    await toggleCheers();
    const mixed = await screen(s => button(s, "Start goof") && s.texts.includes("Twitch needs access"), "Cheers work without chat");
    assert(!button(mixed, "Start with manual controls"), "a permitted trigger rules out manual-only mode");
    await click("Start goof");
    const live = await screen(s => button(s, "Stop live goof") && s.texts.includes("Live controls"), "running with Cheers enabled");
    const run = { instanceId: live.focus.instanceId };
    assert((await desktop.rpc("instances.get", run)).controls.cheer_enabled, "the running goof accepts Cheers");
    await toggleCheers();
    await screen(s => button(s, "Stop live goof") && !s.texts.some(t => t.includes("Manual only")), "editing defaults keeps the live trigger");
    await desktop.rpc("ui.stop");
    await desktop.rpc("ui.start");
    const home = await screen(s => s.elements.some(e => e.key === "return-live"), "return directly without opening Configure");
    assert(!home.texts.some(t => t.includes("Manual only")), "the unfocused runner also uses the original triggers");
    await desktop.rpc("ui.click", { target: "key:return-live" });
    await click("Stop live goof");
    await screen(s => button(s, "Resume goof"), "Resume uses saved Cheers, not the new defaults");
    const resume = await authorize("user:read:chat", "channel:read:redemptions");
    assert(button(resume, "Resume goof") && button(resume, "Reconnect Twitch"), "the saved Cheer trigger still needs Bits");
    const full = await authorize("user:read:chat", "channel:read:redemptions", "bits:read");
    assert(full.texts.includes("Ready for Twitch inputs."), "the three saved triggers are sufficient after a direct return");

    await desktop.rpc("ui.stop");
    const copy = join(profile, "workspace", "goofs", "tomato-throw");
    cpSync(join(repoRoot, "goofs", "tomato-throw"), copy, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(copy, "goof.json"), "utf8"));
    manifest.permissions = manifest.permissions.filter(p => p.action !== "twitch.events.read");
    writeFileSync(join(copy, "goof.json"), JSON.stringify(manifest));
    assert((await desktop.rpc("goofs.validate", { goofId: manifest.id })).ok, "copy without the activity grant validates");
    await desktop.rpc("instances.create", { goofId: manifest.id, id: "no-activity", name: "Chat access only" });
    await desktop.rpc("instances.start", { instanceId: "no-activity" });
    await desktop.rpc("ui.start");
    await click("Chat access only");
    const limited = await screen(s => s.focus.instanceId === "no-activity" && s.texts.includes("Check goof permissions"),
      "Twitch access cannot replace the missing goof permission");
    assert(!limited.texts.includes("Ready for Twitch inputs."), "the declared reward cannot reach this running copy");
    await click("Live options");
    const share = await screen(s => button(s, "Copy viewer instructions"), "instructions for the chat-only copy");
    const invitation = share.elements.find(e => e.name === "Copy viewer instructions").description;
    assert(invitation.includes("!tomato") && !invitation.includes("Redeem "), "share chat without inviting unavailable rewards");
    await desktop.rpc("instances.stop", { instanceId: "no-activity" });

    await desktop.rpc("ui.stop");
    const goal = "sub-goal-tracker";
    cpSync(join(repoRoot, "e2e", "fixtures", goal), join(profile, "workspace", "goofs", goal), { recursive: true });
    assert((await desktop.rpc("goofs.validate", { goofId: goal })).ok, "custom activity goof validates");
    await desktop.rpc("instances.create", { goofId: goal, id: "custom-events", name: "Custom events" });
    await desktop.rpc("instances.start", { instanceId: "custom-events" });
    await desktop.rpc("ui.start");
    await click("Custom events");
    await screen(s => s.focus.instanceId === "custom-events" && s.texts.includes("Live controls"), "custom event goof");
    const all = (await desktop.rpc("twitch.scopes")).all;
    reject = "channel.poll.end";
    const baseline = twitch.subscriptions.length;
    const incomplete = await authorize(...all);
    const phases = twitch.subscriptions.slice(baseline).map(t => t.type);
    assert(phases.includes("channel.poll.progress") && !phases.includes("channel.poll.end") &&
      incomplete.texts.includes("Check Twitch events") && !incomplete.texts.includes("Ready for Twitch inputs."),
      "part of a poll subscription does not guarantee all events for a custom goof");
    reject = "";
    const raids = await authorize();
    assert(!raids.texts.some(t => t.includes("Manual only")), "raids can arrive without a scope");
    assert((await authorize(...all)).texts.includes("Ready for Twitch inputs."), "a complete subscription clears the warning");

    await desktop.rpc("ui.key", { key: "cmd+," });
    await desktop.rpc("ui.click", { target: "key:integrations-toggle" });
    await click("Twitch settings");
    await screen(s => s.settingsPage === "Twitch" && button(s, "Disconnect"), "Twitch connection settings");
    const different = { clientId: twitch.clientId, identity: "other-fixture" };
    await desktop.rpc("twitch.connect", { ...different, token: twitch.accessToken, scopes: ["bits:read"] });
    await screen(s => s.twitchConnected && s.twitchScopes.length === 1 && s.twitchScopes.includes("bits:read"),
      "the second identity is active");
    for (const ws of twitch.eventSub.clients) ws.send({ metadata: { message_type: "revocation" }, payload: {} });
    await until(async () => !(await desktop.rpc("twitch.status")).connected, "Twitch revokes the connection");
    const revoked = await screen(s => !s.twitchConnected, "reconnect available");
    assertEqual(revoked.twitchScopes, ["bits:read"], "a lost connection keeps its own identity for reconnect");
    await desktop.rpc("twitch.connect", different);
    await screen(s => s.twitchConnected && s.twitchScopes.length === 1 && s.twitchScopes.includes("bits:read"),
      "the existing credential can reconnect without a replacement");
    delayOffline = true;
    await desktop.rpc("twitch.connect", { ...different, token: twitch.accessToken, scopes: [] });
    await until(() => waiting, "the active subscription is delayed");
    await click("Disconnect");
    await screen(s => !s.twitchConnected && s.texts.includes("Twitch disconnected"), "disconnect during EventSub setup");
    release.resolve();
    await until(() => twitch.eventSub.clients.size === 0, "discard the old socket after its response");
    assert(!(await desktop.rpc("twitch.status")).connected, "a delayed subscription cannot reconnect the old identity");
    const connections = twitch.connections();
    await desktop.rpc("twitch.connect", different);
    assert(!(await desktop.rpc("ui.snapshot", { waitMs: 350 })).twitchConnected && twitch.connections() === connections,
      "the disconnected identity is not available for reactivation");
  } finally {
    release.resolve();
    await desktop.close();
    await twitch.close();
    await obs?.close();
    rmSync(obsConfigDir, { recursive: true, force: true });
  }
}

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { startFakeObs, startFakeTwitch } from "../lib/fake-services.mjs";
import { assert, assertEqual, waitFor } from "../lib/util.mjs";
import { WsClient } from "../lib/ws.mjs";

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function makeToneWav(freq = 440, seconds = 0.1, rate = 8000) {
  const frames = Math.floor(seconds * rate);
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + frames * 2, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(frames * 2, 40);
  for (let index = 0; index < frames; index += 1) {
    const value = Math.round(8000 * Math.sin((2 * Math.PI * freq * index) / rate));
    bytes.writeInt16LE(value, 44 + index * 2);
  }
  return bytes;
}

async function startSlowLlm() {
  const port = await freePort();
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  let started = false;
  let dsmlCalls = 0;
  let wrappedDsmlCalls = 0;
  let nativeCalls = 0;
  const calls = [];
  const ttsCalls = [];
  const ttsAudioBytes = makeToneWav();
  const server = createHttpServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      if (req.method === "POST" && req.url === "/audio/speech") {
        ttsCalls.push({ headers: req.headers, body: rawBody });
        res.writeHead(200, { "content-type": "audio/wav" });
        res.end(ttsAudioBytes);
        return;
      }
      if (req.method !== "POST" || req.url !== "/chat/completions") {
        res.statusCode = 404;
        res.end();
        return;
      }
      started = true;
      const body = rawBody;
      calls.push({ headers: req.headers, body });
      let content = "slow completion";
      let toolCalls = null;
      let finishReason = "stop";
      if (body.includes("Goofs Factory agent")) {
        if (body.includes("use native tool")) {
          nativeCalls += 1;
          if (nativeCalls === 1) {
            content = null;
            toolCalls = [{
              id: "call_1",
              type: "function",
              function: { name: "list_files", arguments: JSON.stringify({ path: "." }) },
            }];
            finishReason = "tool_calls";
          } else {
            content = JSON.stringify({ message: "native tool handled" });
          }
        } else if (body.includes("use raw dsml tool")) {
          content = '<｜DSML｜ calls>\n<｜DSML｜ invoke name="list_files">\n<｜DSML｜ parameter name="path" string="true">.</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>';
        } else if (body.includes("use wrapped dsml tool")) {
          wrappedDsmlCalls += 1;
          content = wrappedDsmlCalls === 1
            ? '<｜DSML｜ calls>\n<｜DSML｜ invoke name="tool_calls">\n<｜DSML｜ parameter name="tool_calls" string="true">[{"tool":"list_files","path":"."}]</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>'
            : JSON.stringify({ message: "wrapped dsml handled" });
        } else if (body.includes("use dsml tool")) {
          dsmlCalls += 1;
          content = dsmlCalls === 1
            ? '<｜DSML｜ calls>\n<｜DSML｜ invoke name="list_files">\n<｜DSML｜ parameter name="path" string="true">.</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>'
            : JSON.stringify({ message: "dsml tool handled" });
        } else {
          content = JSON.stringify({ message: "broker agent reply" });
        }
      } else if (body.includes("direct tool probe")) {
        content = null;
        toolCalls = [{
          id: "call_direct",
          type: "function",
          function: { name: "list_files", arguments: JSON.stringify({ path: "." }) },
        }];
        finishReason = "tool_calls";
      }
      await gate;
      res.writeHead(200, { "content-type": "application/json" });
      const message = { role: "assistant", content };
      if (toolCalls) message.tool_calls = toolCalls;
      res.end(JSON.stringify({
        id: "slow-llm",
        object: "chat.completion",
        choices: [{ index: 0, message, finish_reason: finishReason }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    url: "http://127.0.0.1:" + port,
    calls,
    ttsCalls,
    ttsAudioBytes,
    isStarted: () => started,
    release: () => release(),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export default async function run() {
  const slowLlm = await startSlowLlm();
  const obs = await startFakeObs({ password: "obs-secret" });
  const twitch = await startFakeTwitch({ clientId: "client-123", accessToken: "access-123" });
  const obsConfigDir = mkdtempSync(join(tmpdir(), "goofs-obs-live-"));
  mkdirSync(join(obsConfigDir, "plugin_config", "obs-websocket"), { recursive: true });
  writeFileSync(join(obsConfigDir, "plugin_config", "obs-websocket", "config.json"), JSON.stringify({
    first_load: false,
    server_enabled: true,
    server_port: Number(new URL(obs.url).port),
    alerts_enabled: false,
    auth_required: true,
    server_password: "obs-secret",
  }));
  const profile = mkdtempSync(join(tmpdir(), "goofs-live-"));
  const workspace = join(profile, "workspace");
  const desktop = await startDesktop({
    testMode: false,
    profile,
    port: await freePort(),
    env: {
      GOOFS_WORKSPACE: workspace,
      GOOFS_FILE_SECRETS: "1",
      GOOFS_OBS_CONFIG_DIR: obsConfigDir,
      GOOFS_OBS_RUNNING: "1",
      GOOFS_TWITCH_CLIENT_ID: twitch.clientId,
      GOOFS_TWITCH_OAUTH_URL: twitch.oauthUrl,
      GOOFS_TWITCH_HELIX_URL: twitch.helixUrl,
      GOOFS_TWITCH_EVENTSUB_URL: twitch.eventSubUrl,
      GOOFS_BYOK_LLM_BASE_URL: slowLlm.url,
      GOOFS_TEST_BYOK_KEY: "live-byok-key",
      GOOFS_TEST_LLM_VENDOR: "openai",
      GOOFS_TEST_TTS_VENDOR: "openai-speech",
      GOOFS_TEST_TTS_BASE_URL: slowLlm.url,
    },
  });
  try {
    await desktop.rpc("settings.set", { key: "integration.llm.mode", value: "byok" });
    await desktop.rpc("settings.set", { key: "integration.tts.mode", value: "byok" });
    const scopes = await desktop.rpc("twitch.scopes", {});
    const allScopes = scopes.all;

    const obsDetected = await desktop.rpc("obs.detect", {});
    assert(obsDetected.configFound === true && obsDetected.configEnabled === true && obsDetected.running === true, "obs.detect reads the live fake OBS config");
    assert(obsDetected.connected === true && obsDetected.online === true, "obs.detect connects to the live fake OBS without a typed password");
    assertEqual(obsDetected.state.scenes, ["Scene", "Break"], "obs.detect reads the live scene list through the config password");
    assertEqual(obs.authFailures.length, 0, "obs.detect authenticates with the password from the OBS config");
    const autoStatus = await desktop.rpc("obs.status", {});
    assert(autoStatus.online === true && autoStatus.url === obs.url, "obs.status uses the detected OBS endpoint");

    const obsConnected = await desktop.rpc("obs.connect", {
      url: obs.url,
      password: "obs-secret",
      writeMode: "Live",
    });
    assert(obsConnected.connected === true && obsConnected.online === true, "live OBS connects with a password");
    assertEqual(obsConnected.state.scenes, ["Scene", "Break"], "live OBS reads the scene list over obs-websocket");
    assertEqual(obsConnected.state.current_scene, "Scene", "live OBS reads the current scene");
    assertEqual(obsConnected.state.inputs, ["Microphone", "Desktop"], "live OBS reads the inputs");
    assertEqual(obs.authFailures.length, 0, "live OBS authenticates with the obs-websocket challenge");
    assert(obs.requests.some((request) => request.requestType === "GetSceneList"), "live OBS sends allowlisted requests");
    const obsStatus = await desktop.rpc("obs.status", {});
    assert(obsStatus.online === true && obsStatus.state.scenes.length === 2, "live OBS status reports the connected studio");
    const switched = await desktop.rpc("obs.write", { operation: "scene.switch", target: "Break" });
    assert(switched.result === "Applied" && obs.state.current_scene === "Break", "live OBS write switches the real scene");
    assertEqual((await desktop.rpc("obs.read", {})).state.current_scene, "Break", "live OBS read sees the switched scene");
    const reverted = await desktop.rpc("obs.revert", {});
    assert(reverted.reverted === true && reverted.result === "Applied" && obs.state.current_scene === "Scene", "live OBS revert restores the scene");
    const reconnected = await desktop.rpc("obs.connect", { url: obs.url, writeMode: "Live" });
    assert(reconnected.connected === true && reconnected.state.current_scene === "Scene", "live OBS reconnects with the stored password");

    const goalSource = join(repoRoot, "e2e", "fixtures", "sub-goal-tracker");
    const goalDest = join(desktop.profile, "workspace", "goofs", "sub-goal-tracker");
    mkdirSync(goalDest, { recursive: true });
    cpSync(goalSource, goalDest, { recursive: true });
    const goalValidation = await desktop.rpc("goofs.validate", { goofId: "sub-goal-tracker" });
    assert(goalValidation.ok === true, "the Twitch goal fixture validates");
    await desktop.rpc("instances.create", { goofId: "sub-goal-tracker", id: "sg" });
    await desktop.rpc("instances.start", { instanceId: "sg" });
    const connected = await desktop.rpc("twitch.connect", {
      clientId: twitch.clientId,
      identity: "streamer",
      token: twitch.accessToken,
      refreshToken: twitch.refreshToken,
      scopes: allScopes,
    });
    assert(connected.scopes && connected.scopes.all.length > 0, "live Twitch accepts the token and identity");
    await waitFor(async () => {
      const status = await desktop.rpc("twitch.status", {});
      return status.connected === true;
    }, { timeout: 8000, label: "live Twitch status connected" });
    await waitFor(() => twitch.eventSub.clients.size > 0, { timeout: 8000, label: "EventSub websocket connected" });
    assert(twitch.subscriptions.length > 0, "live Twitch creates EventSub subscriptions over Helix");
    const types = twitch.subscriptions.map((subscription) => subscription.type);
    assert(types.includes("channel.subscribe") && types.includes("channel.cheer"), "live Twitch subscribes to the requested event kinds");
    const helixHits = twitch.requests.filter((request) => request.path.startsWith("/helix/"));
    assert(helixHits.length > 0, "live Twitch calls Helix");
    assert(helixHits.every((hit) => hit.headers["client-id"] === twitch.clientId), "live Twitch sends the configured client id");
    assert(helixHits.every((hit) => (hit.headers.authorization || "").startsWith("Bearer ")), "live Twitch sends the bearer token");
    await waitFor(async () => {
      const sg = await desktop.rpc("instances.state", { instanceId: "sg" });
      const kinds = (sg.state.events || []).map((event) => event.kind);
      return kinds.includes("subscription") && kinds.includes("cheer") ? sg : null;
    }, { timeout: 8000, label: "live EventSub notifications reach the goof" });
    const sgState = await desktop.rpc("instances.state", { instanceId: "sg" });
    assert(sgState.state.supporters.includes("viewer"), "live Twitch event payloads carry the user name");
    const tick = await desktop.rpc("instances.event", { instanceId: "sg", event: { type: "tick", payload: {} } });
    assert(JSON.stringify(tick.effects).includes("twitch.events.read"), "live Twitch events.read binding settles");

    const fixtureSource = join(repoRoot, "e2e", "fixtures", "outward-denied");
    const fixtureDest = join(desktop.profile, "workspace", "goofs", "outward-denied");
    mkdirSync(fixtureDest, { recursive: true });
    cpSync(fixtureSource, fixtureDest, { recursive: true });
    const manifestPath = join(fixtureDest, "goof.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.permissions = [
      { action: "obs.scene.switch", resource: "obs/scene/*", effect: "allow" },
      { action: "obs.state.read", resource: "obs", effect: "allow" },
      { action: "twitch.chat.read", resource: "twitch/chat", effect: "allow" },
      { action: "twitch.poll.manage", resource: "twitch/poll", effect: "allow" },
      { action: "twitch.prediction.manage", resource: "twitch/prediction", effect: "allow" },
      { action: "twitch.points.manage", resource: "twitch/points", effect: "allow" },
    ];
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const validation = await desktop.rpc("goofs.validate", { goofId: "outward-denied" });
    assert(validation.ok === true, "the live OBS fixture validates");
    await desktop.rpc("instances.create", { goofId: "outward-denied", id: "live-obs" });
    await desktop.rpc("instances.start", { instanceId: "live-obs" });
    const journalBefore = (await desktop.rpc("obs.status", {})).journal.length;
    await desktop.rpc("instances.event", {
      instanceId: "live-obs",
      event: { type: "custom", name: "obs", payload: {} },
    });
    await waitFor(async () => {
      const state = await desktop.rpc("instances.state", { instanceId: "live-obs" });
      return state.state.mode === "obs" && state.state.denied === false && state.state.error === "" ? state : null;
    }, { timeout: 8000, label: "live OBS goof effect settles asynchronously" });
    assertEqual(obs.state.current_scene, "Break", "the live goof binding switched OBS");
    await waitFor(async () => {
      const status = await desktop.rpc("obs.status", {});
      return status.journal.length > journalBefore ? status : null;
    }, { timeout: 8000, label: "live OBS effect is journaled" });

    obs.emit("CurrentProgramSceneChanged", { sceneName: "Break" }, 4);
    await waitFor(async () => {
      const state = await desktop.rpc("instances.state", { instanceId: "live-obs" });
      return state.state.observed === "obs.CurrentProgramSceneChanged" ? state : null;
    }, { timeout: 8000, label: "live OBS change event reaches the granted goof" });

    await desktop.rpc("obs.setWriteMode", { writeMode: "Live" });
    await desktop.rpc("obs.write", { operation: "scene.switch", target: "Scene" });
    await desktop.rpc("obs.setWriteMode", { instanceId: "live-obs", writeMode: "ReadOnly" });
    const readOnlyMode = await desktop.rpc("obs.status", { instanceId: "live-obs" });
    assertEqual(readOnlyMode.writeMode, "ReadOnly", "per-instance OBS mode overrides the host mode");
    const journalBeforeReadOnlyGoof = (await desktop.rpc("obs.status", {})).journal.length;
    await desktop.rpc("instances.event", {
      instanceId: "live-obs",
      event: { type: "custom", name: "obs", payload: {} },
    });
    await waitFor(async () => {
      const state = await desktop.rpc("instances.state", { instanceId: "live-obs" });
      return state.state.mode === "obs" ? state : null;
    }, { timeout: 8000, label: "read-only per-instance OBS write settles" });
    assertEqual(obs.state.current_scene, "Scene", "a read-only per-instance mode refuses the goof OBS write");
    assertEqual((await desktop.rpc("obs.status", {})).journal.length, journalBeforeReadOnlyGoof, "a refused per-instance OBS write is not journaled");

    await desktop.rpc("obs.setWriteMode", { instanceId: "live-obs", writeMode: "Confirm" });
    const confirmJournal = (await desktop.rpc("obs.status", {})).journal.length;
    await desktop.rpc("instances.event", {
      instanceId: "live-obs",
      event: { type: "custom", name: "obs", payload: {} },
    });
    let pendingScene = null;
    await waitFor(async () => {
      const status = await desktop.rpc("obs.status", { instanceId: "live-obs" });
      pendingScene = status.pending.find((item) => item.instanceId === "live-obs" && item.operation === "scene.switch") || null;
      return pendingScene;
    }, { timeout: 8000, label: "confirm-mode goof OBS write waits for a decision" });
    assertEqual(obs.state.current_scene, "Scene", "a confirm-mode goof OBS write does not apply before confirmation");
    const confirmedGoof = await desktop.rpc("obs.confirm", { id: pendingScene.id, allow: true });
    assert(confirmedGoof.result === "Applied" && obs.state.current_scene === "Break", "confirming the pending goof OBS write applies it");
    assert((await desktop.rpc("obs.status", {})).journal.length > confirmJournal, "confirmed goof OBS write is journaled");

    const runTwitchOp = async (op, args) => {
      const before = await desktop.rpc("instances.state", { instanceId: "live-obs" });
      await desktop.rpc("instances.event", {
        instanceId: "live-obs",
        event: { type: "custom", name: "twitch-op", payload: { op, args } },
      });
      const state = await waitFor(async () => {
        const current = await desktop.rpc("instances.state", { instanceId: "live-obs" });
        if (current.state.mode !== "twitch:" + op) return null;
        if (current.state.result === before.state.result && before.state.mode === "twitch:" + op) return null;
        return current;
      }, { timeout: 8000, interval: 25, label: "twitch op " + op });
      assert(!state.state.denied, "twitch op " + op + " succeeded: " + state.state.error);
      return JSON.parse(state.state.result);
    };
    const chatHistory = await runTwitchOp("chat.read", { limit: 20 });
    assert(chatHistory.messages.some((message) => message.author === "viewer" && message.body === "!hello"), "live Twitch chat history cache serves EventSub chat messages");
    const createdPoll = await runTwitchOp("poll.manage", { action: "create", title: "Choice?", options: ["A", "B"], durationSeconds: 60 });
    assert(createdPoll.id && createdPoll.state === "open", "live Twitch poll.manage creates a poll");
    const endedPoll = await runTwitchOp("poll.manage", { action: "end", pollId: createdPoll.id, status: "terminated" });
    assert(endedPoll.state === "closed" && twitch.polls.find((poll) => poll.id === createdPoll.id)?.status === "TERMINATED", "live Twitch poll.manage ends a poll");
    const createdPrediction = await runTwitchOp("prediction.manage", { question: "Winner?", outcomes: ["A", "B"], windowSeconds: 60 });
    assert(createdPrediction.id && createdPrediction.state === "open" && createdPrediction.outcomes.length === 2, "live Twitch prediction.manage creates a prediction");
    const lockedPrediction = await runTwitchOp("prediction.manage", { action: "lock", predictionId: createdPrediction.id });
    assert(lockedPrediction.state === "locked", "live Twitch prediction.manage locks a prediction");
    const resolvedPrediction = await runTwitchOp("prediction.manage", { action: "resolve", predictionId: createdPrediction.id, winningOutcomeId: createdPrediction.outcomes[0].id });
    assert(resolvedPrediction.state === "closed" && twitch.predictions.find((prediction) => prediction.id === createdPrediction.id)?.winning_outcome_id === createdPrediction.outcomes[0].id, "live Twitch prediction.manage resolves a prediction");
    const rewards = await runTwitchOp("points.manage", { action: "rewards" });
    assert(rewards.rewards.some((reward) => reward.id === "reward-1" && reward.title === "Hydrate"), "live Twitch points.manage reads custom rewards");
    const updatedReward = await runTwitchOp("points.manage", { action: "update_reward", rewardId: "reward-1", title: "Hydrated", isEnabled: false });
    assert(updatedReward.reward.title === "Hydrated" && updatedReward.reward.is_enabled === false, "live Twitch points.manage updates a custom reward");
    const redemptions = await runTwitchOp("points.manage", { action: "redemptions", rewardId: "reward-1" });
    assert(redemptions.redemptions.some((redemption) => redemption.id === "redemption-1" && redemption.status === "UNFULFILLED"), "live Twitch points.manage reads redemptions");
    const resolvedRedemptions = await runTwitchOp("points.manage", { action: "fulfill", rewardId: "reward-1", redemptionIds: ["redemption-1"] });
    assert(resolvedRedemptions.resolved === 1 && resolvedRedemptions.fulfilled === true && resolvedRedemptions.status === "FULFILLED", "live Twitch points.manage fulfills redemptions");
    assert(twitch.redemptions.find((redemption) => redemption.id === "redemption-1")?.status === "FULFILLED", "live Twitch points.manage updates the redemption status");

    const deviceAuth = await desktop.rpc("twitch.authBegin", { flow: "device", identity: "device-user" });
    assert(deviceAuth.userCode === "ABCD-1234" && deviceAuth.deviceCode === "device-1" && deviceAuth.verificationUri.includes("activate"), "Twitch device code auth starts with a user code");
    const devicePending = await desktop.rpc("twitch.authPoll", {});
    assertEqual(devicePending.status, "pending", "Twitch device code reports pending while authorization waits");
    const deviceConnected = await desktop.rpc("twitch.authPoll", {});
    assert(deviceConnected.connected === true, "Twitch device code poll connects after authorization");
    assert(twitch.requests.some((request) => request.path === "/oauth2/token" && String(request.body?.grant_type || "").includes("device_code")), "Twitch device code exchanges the device code at the OAuth endpoint");

    const loopbackAuth = await desktop.rpc("twitch.authBegin", { flow: "loopback", identity: "loopback-user" });
    const authorize = new URL(loopbackAuth.authorizeUrl);
    assert(authorize.searchParams.get("code_challenge_method") === "S256" && (authorize.searchParams.get("code_challenge") || "").length >= 20, "Twitch loopback auth sends an S256 PKCE challenge");
    assertEqual(authorize.searchParams.get("client_id"), twitch.clientId, "Twitch loopback auth uses the configured public client id");
    assert(authorize.searchParams.get("redirect_uri") === loopbackAuth.redirectUri && loopbackAuth.redirectUri.startsWith("http://localhost:"), "Twitch loopback auth redirects to the local loopback listener");
    assertEqual(authorize.searchParams.get("state"), loopbackAuth.state, "Twitch loopback auth carries a state nonce");
    const callback = await fetch(loopbackAuth.redirectUri + "?code=loopback-code&state=" + encodeURIComponent(loopbackAuth.state));
    assertEqual(callback.status, 200, "Twitch loopback callback answers the browser");
    const loopbackConnected = await waitFor(async () => {
      const result = await desktop.rpc("twitch.authPoll", {});
      return result.connected === true ? result : null;
    }, { timeout: 8000, interval: 50, label: "Twitch loopback PKCE token exchange" });
    assert(loopbackConnected.connected === true, "Twitch loopback PKCE poll connects with the exchanged token");
    const codeRequest = [...twitch.requests].reverse().find((request) => request.path === "/oauth2/token" && request.body?.grant_type === "authorization_code");
    assert(codeRequest && codeRequest.body.code === "loopback-code" && codeRequest.body.redirect_uri === loopbackAuth.redirectUri && typeof codeRequest.body.code_verifier === "string" && codeRequest.body.code_verifier.length >= 43, "Twitch loopback PKCE exchanges the code with its verifier");

    await waitFor(() => twitch.eventSub.clients.size > 0 ? true : null, { timeout: 8000, label: "EventSub connected after loopback auth" });
    const connectionsBefore = twitch.connections();
    const subscriptionsBefore = twitch.subscriptions.length;
    twitch.reconnect();
    await waitFor(() => twitch.connections() > connectionsBefore && twitch.subscriptions.length > subscriptionsBefore ? true : null, { timeout: 8000, interval: 25, label: "EventSub reconnect and resubscribe" });
    assert(twitch.connections() > connectionsBefore, "EventSub opens a new socket on session_reconnect");
    assert(twitch.subscriptions.length > subscriptionsBefore, "EventSub recreates subscriptions on the reconnected session");

    twitch.emitNotification("channel.chat.message", { broadcaster_user_name: "streamer", chatter_user_name: "viewer", message: { text: "dedup-check" } }, "dup-msg-1");
    await waitFor(async () => {
      const chat = await desktop.rpc("twitch.chatRead", { limit: 200 });
      return chat.messages.some((message) => message.body === "dedup-check") ? chat : null;
    }, { timeout: 8000, interval: 25, label: "EventSub chat notification reaches the cache" });
    twitch.emitNotification("channel.chat.message", { broadcaster_user_name: "streamer", chatter_user_name: "viewer", message: { text: "dedup-check" } }, "dup-msg-1");
    twitch.emitNotification("channel.chat.message", { broadcaster_user_name: "streamer", chatter_user_name: "viewer", message: { text: "after-dup" } }, "dup-msg-2");
    await waitFor(async () => {
      const chat = await desktop.rpc("twitch.chatRead", { limit: 200 });
      return chat.messages.some((message) => message.body === "after-dup") ? chat : null;
    }, { timeout: 8000, interval: 25, label: "EventSub chat after duplicate message" });
    const deduped = await desktop.rpc("twitch.chatRead", { limit: 200 });
    assertEqual(deduped.messages.filter((message) => message.body === "dedup-check").length, 1, "EventSub drops a replayed notification message id");

    const slowSource = join(repoRoot, "e2e", "fixtures", "slow-effect");
    const slowDest = join(desktop.profile, "workspace", "goofs", "slow-effect");
    mkdirSync(slowDest, { recursive: true });
    cpSync(slowSource, slowDest, { recursive: true });
    const slowValidation = await desktop.rpc("goofs.validate", { goofId: "slow-effect" });
    assert(slowValidation.ok === true, "the slow-effect fixture validates");
    await desktop.rpc("instances.create", { goofId: "slow-effect", id: "slow" });
    await desktop.rpc("instances.start", { instanceId: "slow" });
    const slowEvent = await desktop.rpc("instances.event", {
      instanceId: "slow",
      event: { type: "custom", name: "slow", payload: {} },
    });
    assert(slowEvent.effects.some((effect) => effect.pending === true && effect.effect?.type === "LlmComplete"), "the slow event starts an asynchronous LLM effect");
    await waitFor(async () => {
      const state = await desktop.rpc("instances.state", { instanceId: "slow" });
      return state.state.llmStarted === true && state.state.llmDone === false ? state : null;
    }, { timeout: 8000, label: "slow LLM effect is pending" });
    const chatDuring = await desktop.rpc("instances.event", {
      instanceId: "slow",
      event: { type: "chat", message: { author: "viewer", body: "during slow" } },
    });
    assert(chatDuring.state.chatCount === 1 && chatDuring.state.lastChat === "during slow", "chat is handled while the slow LLM effect is pending");
    assert(chatDuring.state.llmDone === false, "the slow LLM effect has not blocked chat");
    await waitFor(() => slowLlm.isStarted() ? true : null, { timeout: 8000, label: "slow LLM request reached the vendor" });
    slowLlm.release();
    await waitFor(async () => {
      const state = await desktop.rpc("instances.state", { instanceId: "slow" });
      return state.state.llmDone === true && state.state.llmReply === "slow completion" ? state : null;
    }, { timeout: 8000, label: "slow LLM effect completes" });
    const slowFinal = await desktop.rpc("instances.state", { instanceId: "slow" });
    assert(slowFinal.state.chatCount === 1 && slowFinal.state.lastChat === "during slow" && slowFinal.state.error === "", "the async effect preserves chat state and has no error");
    assert(slowLlm.calls.length === 1 && slowLlm.calls[0].headers.authorization === "Bearer live-byok-key", "the slow LLM effect reached the BYOK vendor");

    const ttsSource = join(repoRoot, "e2e", "fixtures", "tts-audio");
    const ttsDest = join(desktop.profile, "workspace", "goofs", "tts-audio");
    mkdirSync(ttsDest, { recursive: true });
    cpSync(ttsSource, ttsDest, { recursive: true });
    const ttsValidation = await desktop.rpc("goofs.validate", { goofId: "tts-audio" });
    assert(ttsValidation.ok === true, "the tts-audio fixture validates");
    const ttsInstance = await desktop.rpc("instances.create", { goofId: "tts-audio", id: "tts-goof" });
    await desktop.rpc("instances.start", { instanceId: "tts-goof" });
    const ttsWs = await WsClient.connect(desktop.ready.url.replace(/^http/, "ws") + "/ws/obs/tts-goof?key=" + ttsInstance.capability);
    try {
      ttsWs.send({ type: "hello", instanceId: "tts-goof" });
      await ttsWs.next((message) => message && message.type === "state", 5000, "tts initial state");
      await desktop.rpc("instances.event", {
        instanceId: "tts-goof",
        event: { type: "custom", name: "speak", payload: {} },
      });
      const ttsAudioFrame = await ttsWs.next((message) => message && message.type === "audio", 8000, "tts audio event");
      assert(ttsAudioFrame.op === "play" && typeof ttsAudioFrame.cue === "string" && ttsAudioFrame.cue.startsWith("tts-"), "the live TTS effect publishes an audio clip cue to the overlay");
      assertEqual(ttsAudioFrame.mime, "audio/mpeg", "the live TTS clip carries its audio mime");
      assert(Buffer.from(ttsAudioFrame.bytes, "base64").equals(slowLlm.ttsAudioBytes), "the live TTS audio event carries the vendor audio bytes");
      await waitFor(async () => {
        const state = await desktop.rpc("instances.state", { instanceId: "tts-goof" });
        return state.state.spoken === true && state.state.error === "" ? state : null;
      }, { timeout: 8000, label: "live TTS effect completes" });
      assert(slowLlm.ttsCalls.length === 1 && slowLlm.ttsCalls[0].body.includes("hello tts"), "the live TTS effect sent the phrase to the BYOK vendor");
      assert(slowLlm.ttsCalls[0].headers.authorization === "Bearer live-byok-key", "the live TTS effect authenticates with the BYOK key");
    } finally {
      ttsWs.close();
    }

    const brokerSession = await desktop.rpc("agent.session.create", { kind: "app", title: "broker agent" });
    const brokerTurn = await desktop.rpc("agent.session.message", {
      sessionId: brokerSession.id,
      content: "hello from the live agent",
    });
    assert(brokerTurn.status === "completed" && brokerTurn.messages.some((message) => message.role === "assistant" && message.content === "broker agent reply"), "the release agent broker completes a session turn");
    assert(slowLlm.calls.some((call) => call.body.includes("Goofs Factory agent") && call.body.includes("hello from the live agent")), "the agent turn reached the configured model with its prompt");
    await desktop.rpc("settings.set", { key: "integration.llm.model", value: "deepseek-v3.2" });
    const nativeSession = await desktop.rpc("agent.session.create", { kind: "app", title: "native tool agent" });
    const nativeTurn = await desktop.rpc("agent.session.message", { sessionId: nativeSession.id, content: "use native tool" });
    assert(nativeTurn.status === "completed" && nativeTurn.messages.some((message) => message.role === "assistant" && message.content === "native tool handled"), "the release agent broker handles structured provider tool calls");
    const nativeHistory = await desktop.rpc("agent.session.get", { sessionId: nativeSession.id });
    assert(nativeHistory.messages.some((message) => message.role === "tool" && message.content.includes("workspace.list") && message.content.includes('"ok":true')), "the structured tool call runs the workspace tool");
    const directTools = await desktop.rpc("llm.complete", {
      prompt: "direct tool probe",
      tools: [
        {
          name: "list_files",
          description: "List files",
          parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        },
      ],
    });
    assert(
      Array.isArray(directTools.toolCalls) &&
        directTools.toolCalls[0].name === "list_files" &&
        directTools.toolCalls[0].arguments.path === ".",
      "structured provider tool calls cross the LLM boundary"
    );
    assert(
      slowLlm.calls.some((call) => call.body.includes('"tools"') && call.body.includes('"list_files"')),
      "tool definitions are sent to the vendor in native format"
    );
    const dsmlSession = await desktop.rpc("agent.session.create", { kind: "app", title: "dsml agent" });
    const dsmlTurn = await desktop.rpc("agent.session.message", { sessionId: dsmlSession.id, content: "use dsml tool" });
    assert(dsmlTurn.status === "completed" && dsmlTurn.messages.some((message) => message.role === "assistant" && message.content === "dsml tool handled"), "the DeepSeek fallback parses DSML tool calls");
    const dsmlHistory = await desktop.rpc("agent.session.get", { sessionId: dsmlSession.id });
    assert(dsmlHistory.messages.some((message) => message.role === "tool" && message.content.includes("workspace.list") && message.content.includes('"ok":true')), "the parsed DSML call runs the workspace tool");
    const wrappedSession = await desktop.rpc("agent.session.create", { kind: "app", title: "wrapped dsml agent" });
    const wrappedTurn = await desktop.rpc("agent.session.message", { sessionId: wrappedSession.id, content: "use wrapped dsml tool" });
    assert(wrappedTurn.status === "completed" && wrappedTurn.messages.some((message) => message.role === "assistant" && message.content === "wrapped dsml handled"), "the DeepSeek fallback parses wrapped DSML tool calls");
    await desktop.rpc("settings.set", { key: "integration.llm.model", value: "gpt-4o-mini" });
    const plainSession = await desktop.rpc("agent.session.create", { kind: "app", title: "plain dsml agent" });
    const plainTurn = await desktop.rpc("agent.session.message", { sessionId: plainSession.id, content: "use raw dsml tool" });
    assert(plainTurn.status === "completed" && plainTurn.messages.some((message) => message.role === "assistant" && message.content.includes("<｜DSML｜")), "non-DeepSeek models keep DSML text as a plain message");
    const plainHistory = await desktop.rpc("agent.session.get", { sessionId: plainSession.id });
    assert(!plainHistory.messages.some((message) => message.role === "tool" && message.content.includes("workspace.list")), "non-DeepSeek models do not execute leaked DSML as tools");
    const contractSource = join(repoRoot, "e2e", "fixtures", "contract-violation");
    const contractDest = join(desktop.profile, "workspace", "goofs", "contract-violation");
    mkdirSync(contractDest, { recursive: true });
    cpSync(contractSource, contractDest, { recursive: true });
    const contractValidation = await desktop.rpc("goofs.validate", { goofId: "contract-violation" });
    assert(contractValidation.ok === true, "the contract-violation fixture validates");
    await desktop.rpc("instances.create", { goofId: "contract-violation", id: "contract" });
    await desktop.rpc("instances.start", { instanceId: "contract" });
    const badState = await desktop.rpc("instances.event", {
      instanceId: "contract",
      event: { type: "custom", name: "bad", payload: {} },
    }).then(() => null, (error) => error);
    assert(badState && badState.code === "state_type", "a state publish outside the contract is rejected (got " + badState?.code + ")");
    const afterBad = await desktop.rpc("instances.state", { instanceId: "contract" });
    assert(afterBad.state.count === 0 && afterBad.state.gate === false, "the rejected state publish leaves the previous valid state intact");
    const goodState = await desktop.rpc("instances.event", {
      instanceId: "contract",
      event: { type: "custom", name: "good", payload: {} },
    });
    assert(goodState.state.gate === true && goodState.state.count === 0, "a valid state publish still succeeds after a rejected one");

    await desktop.rpc("instances.create", { goofId: "chat-chaos-meter", id: "controls-guard" });
    await desktop.rpc("instances.start", { instanceId: "controls-guard" });
    const badControl = await desktop.rpc("instances.controls.set", {
      instanceId: "controls-guard", controlId: "threshold", value: 200,
    }).then(() => null, (error) => error);
    assert(badControl && badControl.code === "control_invalid", "an out-of-range slider control is rejected");
    const unknownControl = await desktop.rpc("instances.controls.set", {
      instanceId: "controls-guard", controlId: "not_declared", value: true,
    }).then(() => null, (error) => error);
    assert(unknownControl && unknownControl.code === "control_unknown", "an undeclared control is rejected");
    const controlState = await desktop.rpc("instances.state", { instanceId: "controls-guard" });
    assert(controlState.controls.threshold === 60, "rejected control updates leave the previous control value intact");
    const okControl = await desktop.rpc("instances.controls.set", {
      instanceId: "controls-guard", controlId: "threshold", value: 75,
    });
    assert(okControl.controls.threshold === 75 && okControl.state.threshold === 75, "a valid control update still succeeds");

    await desktop.rpc("instances.stop", { instanceId: "contract" });
    const viewPath = join(contractDest, "view.tsx");
    const originalView = readFileSync(viewPath, "utf8");
    writeFileSync(viewPath, originalView + "\n");
    const blockedStart = await desktop.rpc("instances.start", { instanceId: "contract" }).then(() => null, (error) => error);
    assert(blockedStart && blockedStart.code === "instance_not_ready" && blockedStart.message.includes("tree_changed"), "a stale goof manifest blocks instance start");
    const readiness = await desktop.rpc("goofs.readiness", { instanceId: "contract" });
    assert(readiness.status === "needs_regeneration" && readiness.reasons.includes("tree_changed"), "readiness reports the stale instance as needs_regeneration");
    writeFileSync(viewPath, originalView);
    const restoredStart = await desktop.rpc("instances.start", { instanceId: "contract" });
    assert(restoredStart.status === "running", "restoring the goof files lets the instance start again");

    const recoveryProfile = mkdtempSync(join(tmpdir(), "goofs-recover-"));
    try {
      const first = await startDesktop({ profile: recoveryProfile });
      try {
        await first.rpc("instances.create", { goofId: "chat-chaos-meter", id: "recovered" });
        await first.rpc("instances.start", { instanceId: "recovered" });
        const before = await first.rpc("instances.state", { instanceId: "recovered" });
        assert(before.status === "running", "an instance is running before the restart");
      } finally {
        await first.close({ keepProfile: true });
      }
      const second = await startDesktop({ profile: recoveryProfile });
      try {
        const recovered = await second.rpc("instances.state", { instanceId: "recovered" });
        assert(recovered.status === "running", "a running instance is recovered after app restart");
        const event = await second.rpc("instances.event", {
          instanceId: "recovered",
          event: { type: "chat", user: "alice", text: "!hype" },
        });
        assert(event.state.meter === 10, "the recovered instance still processes events");
      } finally {
        await second.close({ keepProfile: true });
      }
    } finally {
      rmSync(recoveryProfile, { recursive: true, force: true });
    }
  } finally {
    await desktop.close();
    await obs.close();
    await twitch.close();
    await slowLlm.close();
    rmSync(obsConfigDir, { recursive: true, force: true });
  }
}

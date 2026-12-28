import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDesktop, repoRoot } from "../lib/desktop.mjs";
import { assert, assertEqual, waitFor } from "../lib/util.mjs";

export default async function run() {
  const profile = mkdtempSync(join(tmpdir(), "goofs-obs-twitch-usage-"));
  const storedKey = "test-byok-key";
  writeFileSync(join(profile, "secrets.json"), JSON.stringify({
    secrets: { "goofs/byok/openai/local/key": storedKey },
  }));
  const desktop = await startDesktop({ profile, env: { GOOFS_TEST_LLM_ROUTES: "1" } });
  const vendorHits = [];
  let vendorServer = null;
  try {
    const fakeAudio = "FAKE-SPEECH-BYTES";
    vendorServer = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        vendorHits.push({
          method: req.method,
          url: req.url || "",
          authorization: req.headers.authorization || "",
          apiKeyHeader: req.headers["x-api-key"] || "",
          body,
        });
        if ((req.url || "").startsWith("/v1/organization/usage/completions")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            data: [{ results: [{ input_tokens: 21, output_tokens: 9, num_model_requests: 2 }] }],
          }));
        } else if ((req.url || "").endsWith("/chat/completions")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            choices: [{ message: { content: "vendor says hello" } }],
            usage: { prompt_tokens: 11, completion_tokens: 4 },
          }));
        } else if ((req.url || "").endsWith("/audio/speech")) {
          res.writeHead(200, { "content-type": "audio/mpeg" });
          res.end(Buffer.from(fakeAudio, "utf8"));
        } else {
          res.writeHead(404, { "content-type": "text/plain" });
          res.end("not a fake vendor path");
        }
      });
    });
    await new Promise((resolve, reject) => {
      vendorServer.once("error", reject);
      vendorServer.listen(0, "127.0.0.1", resolve);
    });
    const vendorUrl = `http://127.0.0.1:${vendorServer.address().port}/v1`;
    const connected = await desktop.rpc("obs.connect", {});
    assert(connected.connected === true && connected.online === true && connected.writeMode === "Confirm", "fake OBS connects with confirm write mode");
    assertEqual(connected.state.scenes, ["Scene", "Break"], "fake OBS exposes two scenes");
    assertEqual(connected.state.current_scene, "Scene", "fake OBS starts on Scene");
    assertEqual(connected.state.inputs, ["Microphone", "Desktop"], "fake OBS exposes two inputs");
    const status = await desktop.rpc("obs.status", {});
    assert(status.online === true && status.journal.length === 0, "OBS status starts online with an empty journal");

    const confirmWrite = async (params) => {
      const pending = await desktop.rpc("obs.write", params);
      assert(pending.result && typeof pending.result === "object" && pending.result.Pending && pending.result.Pending.id, "confirm-mode OBS write returns a pending id");
      assert(pending.pending.some((item) => item.id === pending.result.Pending.id), "pending OBS write is listed for confirmation");
      return desktop.rpc("obs.confirm", { id: pending.result.Pending.id, allow: true });
    };
    const readState = await desktop.rpc("obs.read", {});
    assert(readState.state.current_scene === "Scene" && readState.state.scenes.length === 2, "OBS read returns normalized state");
    const sceneList = await desktop.rpc("obs.read", { request: "GetSceneList" });
    assert(sceneList.request === "GetSceneList" && sceneList.value.currentProgramSceneName === "Scene" && sceneList.value.scenes.length === 2, "OBS allowlisted GetSceneList read answers");
    const currentScene = await desktop.rpc("obs.read", { request: "GetCurrentProgramScene" });
    assert(currentScene.value.currentProgramSceneName === "Scene", "OBS GetCurrentProgramScene answers");
    const inputList = await desktop.rpc("obs.read", { request: "GetInputList" });
    assert(inputList.value.inputs.length === 2, "OBS GetInputList answers");
    const streamStatus = await desktop.rpc("obs.read", { request: "GetStreamStatus" });
    assert(streamStatus.value.outputActive === false, "OBS GetStreamStatus answers");
    const recordStatus = await desktop.rpc("obs.read", { request: "GetRecordStatus" });
    assert(recordStatus.value.outputActive === false, "OBS GetRecordStatus answers");
    const unknownRead = await desktop.rpc("obs.read", { request: "RunArbitraryScript" });
    assert(unknownRead.state && unknownRead.state.scenes.length === 2, "an unknown OBS request falls back to neutral state, not an arbitrary call");

    const switched = await confirmWrite({ operation: "scene.switch", target: "Break" });
    assert(switched.result === "Applied" && switched.journal.length === 1, "OBS scene switch applies and journals after confirmation");
    assert(switched.journal[0].operation === "scene.switch" && switched.journal[0].before === "Scene" && switched.journal[0].after === "Break", "OBS journal records the scene before and after");
    assertEqual((await desktop.rpc("obs.read", {})).state.current_scene, "Break", "OBS scene switch updates the current scene");

    const muted = await confirmWrite({ operation: "input.mute", target: "Microphone", muted: true });
    assert(muted.result === "Applied" && muted.journal.length === 2, "OBS input mute applies and journals");
    const muteRead = await desktop.rpc("obs.read", { request: "GetInputMute" });
    assertEqual(muteRead.value.inputMuted.Microphone, true, "OBS input mute read reflects the change");
    const volume = await confirmWrite({ operation: "input.volume", target: "Microphone", volume: 0.25 });
    assert(volume.result === "Applied" && volume.journal.length === 3, "OBS input volume applies and journals");
    const volumeRead = await desktop.rpc("obs.read", { request: "GetInputVolume" });
    assert(Math.abs(volumeRead.value.inputVolumeMul.Microphone - 0.25) < 0.001, "OBS input volume read reflects the change");
    const filtered = await confirmWrite({ operation: "filter.enabled", target: "Scene/Blur", enabled: true });
    assert(filtered.result === "Applied" && filtered.journal.length === 4, "OBS filter write applies and journals");
    assertEqual(filtered.journal[3].operation, "filter.enabled", "OBS journal names the filter operation");
    assertEqual(filtered.journal[3].before, "false", "OBS journal records the filter before state");
    assertEqual(filtered.journal[3].after, "true", "OBS journal records the filter after state");

    const revertFilter = await desktop.rpc("obs.revert", {});
    assert(revertFilter.reverted === true && revertFilter.entry.operation === "filter.enabled" && revertFilter.result === "Applied", "OBS revert rolls back the newest write");
    const journalAfterRevert = (await desktop.rpc("obs.status", {})).journal;
    assert(journalAfterRevert.length >= 5 && journalAfterRevert[journalAfterRevert.length - 1].after === "false", "reverting the filter journals the confirmed revert");
    const revertScene = await desktop.rpc("obs.revert", { index: 0 });
    assert(revertScene.reverted === true && revertScene.entry.operation === "scene.switch" && revertScene.result === "Applied", "OBS revert by journal index rolls back the scene");
    assertEqual((await desktop.rpc("obs.read", {})).state.current_scene, "Scene", "OBS scene revert restores the original scene");
    const itemWrite = await confirmWrite({ operation: "scene.item.enabled", scene: "Scene", itemId: 1, enabled: false });
    assert(itemWrite.result === "Applied" && itemWrite.journal.some((entry) => entry.operation === "scene.item.enabled" && entry.after === "false"), "OBS scene item write applies and journals");
    const itemDisabled = await desktop.rpc("obs.read", { request: "GetSceneItemEnabled", data: { sceneName: "Scene", sceneItemId: 1 } });
    assertEqual(itemDisabled.value.sceneItemEnabled, false, "OBS scene item read reflects the disabled item");
    const itemRevert = await desktop.rpc("obs.revert", {});
    assert(itemRevert.reverted === true && itemRevert.result === "Applied", "OBS scene item write reverts");
    const itemRestored = await desktop.rpc("obs.read", { request: "GetSceneItemEnabled", data: { sceneName: "Scene", sceneItemId: 1 } });
    assertEqual(itemRestored.value.sceneItemEnabled, true, "OBS scene item revert restores the item");

    const journalBeforeDenied = (await desktop.rpc("obs.status", {})).journal.length;
    const pendingDenied = await desktop.rpc("obs.write", { operation: "scene.switch", target: "Break" });
    const deniedDecision = await desktop.rpc("obs.confirm", { id: pendingDenied.result.Pending.id, allow: false });
    assert(deniedDecision.denied === true && deniedDecision.result && JSON.stringify(deniedDecision.result).includes("Rejected"), "OBS confirm denies the pending write");
    assertEqual(deniedDecision.journal.length, journalBeforeDenied, "a denied OBS write does not enter the revert journal");
    assertEqual((await desktop.rpc("obs.read", {})).state.current_scene, "Scene", "a denied OBS write leaves the scene unchanged");
    assertEqual(deniedDecision.pending.length, 0, "a denied OBS write leaves no pending confirmation");

    const journalBeforeRejected = (await desktop.rpc("obs.status", {})).journal.length;
    const rejectedPending = await desktop.rpc("obs.write", { operation: "scene.switch", target: "NoSuchScene" });
    const rejectedScene = await desktop.rpc("obs.confirm", { id: rejectedPending.result.Pending.id, allow: true });
    assert(rejectedScene.result && rejectedScene.result !== "Applied" && JSON.stringify(rejectedScene.result).includes("Rejected"), "OBS rejects an unknown scene with the normalized result enum");
    assertEqual(rejectedScene.journal.length, journalBeforeRejected, "a rejected OBS write does not enter the revert journal");
    const unknownWrite = await desktop.rpc("obs.write", { operation: "execute.arbitrary", target: "Scene" }).then(() => null, (error) => error);
    assert(unknownWrite && unknownWrite.code === "invalid_request", "OBS refuses operations outside the allowlist");

    const offlineConnect = await desktop.rpc("obs.connect", { offline: true }).then(() => null, (error) => error);
    assert(offlineConnect && offlineConnect.code === "obs_offline", "connecting to an offline OBS reports offline");
    const offlineStatus = await desktop.rpc("obs.status", {});
    assert(offlineStatus.online === false && offlineStatus.state.scenes.length === 0 && offlineStatus.state.inputs.length === 0, "offline OBS status is neutral");
    const offlineRead = await desktop.rpc("obs.read", {});
    assert(offlineRead.state.scenes.length === 0 && offlineRead.state.current_scene === null && offlineRead.state.streaming === false, "offline OBS reads stay neutral");
    const offlineList = await desktop.rpc("obs.read", { request: "GetSceneList" });
    assert(offlineList.value.scenes.length === 0 && offlineList.value.currentProgramSceneName === null, "offline OBS allowlisted reads return empty neutral values");
    const offlineWrite = await desktop.rpc("obs.write", { operation: "scene.switch", target: "Break" });
    assert(offlineWrite.result === "Offline", "offline OBS writes return the Offline result");
    await desktop.rpc("obs.connect", { offline: false });
    const reconnected = await desktop.rpc("obs.status", {});
    assert(reconnected.online === true && reconnected.state.scenes.length === 2, "OBS reconnects online");

    const journalBeforeReadOnly = (await desktop.rpc("obs.status", {})).journal.length;
    const readOnlyConnected = await desktop.rpc("obs.connect", { writeMode: "ReadOnly" });
    assert(readOnlyConnected.writeMode === "ReadOnly", "OBS connect applies the requested read-only write mode");
    const readOnlyStatus = await desktop.rpc("obs.status", {});
    assert(readOnlyStatus.writeMode === "ReadOnly", "OBS status reports the read-only write mode");
    const readOnlyWrite = await desktop.rpc("obs.write", { operation: "scene.switch", target: "Break" });
    assert(readOnlyWrite.result !== "Applied" && JSON.stringify(readOnlyWrite.result).includes("Rejected"), "read-only OBS write returns the normalized rejected result");
    assertEqual(readOnlyWrite.journal.length, journalBeforeReadOnly, "read-only OBS write adds no revert journal entry");
    assertEqual((await desktop.rpc("obs.read", {})).state.current_scene, "Scene", "read-only OBS write leaves the scene unchanged");
    const liveConnected = await desktop.rpc("obs.connect", { writeMode: "Live" });
    assert(liveConnected.writeMode === "Live", "OBS connect applies live write mode");
    const liveWrite = await desktop.rpc("obs.write", { operation: "scene.switch", target: "Break" });
    assert(liveWrite.result === "Applied" && liveWrite.journal.length === journalBeforeReadOnly + 1, "live OBS write applies and journals");
    assertEqual((await desktop.rpc("obs.read", {})).state.current_scene, "Break", "live OBS write updates the scene");
    const liveRevert = await desktop.rpc("obs.revert", {});
    assert(liveRevert.reverted === true && liveRevert.result === "Applied", "live OBS write reverts cleanly");
    assertEqual((await desktop.rpc("obs.read", {})).state.current_scene, "Scene", "live OBS revert restores the scene");
    const setConfirm = await desktop.rpc("obs.setWriteMode", { writeMode: "Confirm" });
    assert(setConfirm.writeMode === "Confirm", "obs.setWriteMode updates the write mode");

    const goalSource = join(repoRoot, "e2e", "fixtures", "sub-goal-tracker");
    const goalDest = join(desktop.profile, "workspace", "goofs", "sub-goal-tracker");
    mkdirSync(goalDest, { recursive: true });
    cpSync(goalSource, goalDest, { recursive: true });
    const goalValidation = await desktop.rpc("goofs.validate", { goofId: "sub-goal-tracker" });
    assert(goalValidation.ok === true && goalValidation.status === "ready", "the Twitch goal fixture validates");
    const sg = await desktop.rpc("instances.create", { goofId: "sub-goal-tracker", id: "sg" });
    await desktop.rpc("instances.start", { instanceId: "sg" });
    const chatSource = join(repoRoot, "e2e", "fixtures", "slow-effect");
    const chatDest = join(desktop.profile, "workspace", "goofs", "slow-effect");
    mkdirSync(chatDest, { recursive: true });
    cpSync(chatSource, chatDest, { recursive: true });
    const chatValidation = await desktop.rpc("goofs.validate", { goofId: "slow-effect" });
    assert(chatValidation.ok === true && chatValidation.status === "ready", "the chat event fixture validates");
    await desktop.rpc("instances.create", { goofId: "slow-effect", id: "chat-listener" });
    await desktop.rpc("instances.start", { instanceId: "chat-listener" });
    const twitchConnected = await desktop.rpc("twitch.connect", {});
    assert(twitchConnected.connected === true && JSON.stringify(twitchConnected.status).includes("test"), "fake Twitch connects with the test identity");
    const twitchStatus = await desktop.rpc("twitch.status", {});
    assert(twitchStatus.connected === true, "fake Twitch reports connected");
    assert(twitchStatus.scopes && twitchStatus.scopes.points.includes("channel:read:redemptions"), "twitch.status includes the configured scope map");
    const scopes = await desktop.rpc("twitch.scopes", {});
    assert(scopes.chat.includes("user:read:chat") && scopes.chat.includes("user:write:chat"), "twitch.scopes maps chat scopes");
    assert(Array.isArray(scopes.viewers) && scopes.viewers.length === 0, "twitch.scopes maps viewers to the minimal scope set");
    assert(Array.isArray(scopes.stream) && scopes.stream.length === 0, "twitch.scopes maps stream read to the minimal scope set");
    assert(scopes.events.includes("user:read:chat") && scopes.events.includes("channel:read:redemptions") && scopes.events.includes("moderator:read:followers"), "twitch.scopes maps event scopes");
    assert(scopes.polls.includes("channel:read:polls") && scopes.polls.includes("channel:manage:polls"), "twitch.scopes maps poll scopes");
    assert(scopes.predictions.includes("channel:read:predictions") && scopes.predictions.includes("channel:manage:predictions"), "twitch.scopes maps prediction scopes");
    assert(scopes.points.includes("channel:read:redemptions") && scopes.points.includes("channel:manage:redemptions"), "twitch.scopes maps channel point scopes");
    assert(scopes.operations["chat.send"].includes("user:write:chat"), "twitch.scopes keys the minimal map by operation");
    assert(twitchConnected.scopes && twitchConnected.scopes.chat.includes("user:read:chat"), "twitch.connect includes the configured scope map");

    const kinds = [
      ["chat", "ChatMessage"],
      ["subscription", "Subscription"],
      ["raid", "Raid"],
      ["cheer", "Cheer"],
      ["redemption", "Redemption"],
      ["points", "Redemption"],
      ["stream.online", "StreamOnline"],
      ["stream.offline", "StreamOffline"],
      ["follow", "Follow"],
      ["gift", "Gift"],
      ["poll", "Poll"],
      ["prediction", "Prediction"],
    ];
    for (const [kind, expected] of kinds) {
      const emitted = await desktop.rpc("twitch.emit", { kind, user: "viewer" });
      assert(emitted.kind === expected, "twitch.emit " + kind + " returns " + expected);
      assertEqual([emitted.event.kind, emitted.payload.kind], [expected, expected], "event and payload tags for " + kind);
      assert(emitted.payload.id && emitted.payload.atMs > 0, "host identity and time for " + kind);
      const amount = { raid: 128, cheer: 500, gift: 5 }[kind] ?? 0;
      assertEqual(emitted.payload.amount, amount, "host amount for " + kind);
      assert(emitted.instances.includes("sg"), "twitch.emit " + kind + " reaches the sub-goal instance");
    }
    const unsupported = await desktop.rpc("twitch.emit", { kind: "not-an-event" }).then(() => null, e => e);
    assertEqual(unsupported?.code, "invalid_request", "unknown Twitch events are rejected");
    const chatState = await desktop.rpc("instances.state", { instanceId: "chat-listener" });
    assert(chatState.state.chatCount === 1 && chatState.state.lastChat === "!goof", "Twitch chat is delivered as a chat event with author and body");
    const afterFirstChat = Date.now();
    await waitFor(() => (Date.now() > afterFirstChat + 30 ? true : null), { timeout: 2000, interval: 5, label: "the wall clock to advance" });
    await desktop.rpc("twitch.emit", { kind: "chat", user: "viewer" });
    const freshChatState = await waitFor(async () => {
      const state = (await desktop.rpc("instances.state", { instanceId: "chat-listener" })).state;
      return state.chatCount === 2 ? state : null;
    }, { timeout: 3000, interval: 40, label: "the second chat event" });
    assert(freshChatState.lastChatAt >= afterFirstChat + 30, "a chat event is stamped when it arrives, not at the previous event time");
    const pointsEvent = await desktop.rpc("twitch.emit", { kind: "Channel Points", user: "viewer", reward: "Hydrate", points: 250,
      userInput: "More ice", userId: "viewer-2", redemptionId: "redeem-2" });
    assert(!pointsEvent.instances.includes("chat-listener"), "events require twitch.events.read");
    assertEqual([pointsEvent.payload.userInput, pointsEvent.payload.userId, pointsEvent.payload.id],
      ["More ice", "viewer-2", "redeem-2"], "test redemptions preserve text and IDs");
    assert(pointsEvent.kind === "Redemption" && pointsEvent.event.kind === "Redemption" && pointsEvent.event.reward === "Hydrate" && pointsEvent.event.points === 250, "twitch.emit points maps to a redemption event with reward and points");
    assert(pointsEvent.payload.kind.toLowerCase() === "redemption" && pointsEvent.payload.points === 250 && pointsEvent.payload.reward === "Hydrate", "twitch.emit points payload carries the reward and points");
    const sgState = await desktop.rpc("instances.state", { instanceId: "sg" });
    const eventKinds = sgState.state.events.map((event) => event.kind);
    for (const kind of ["subscription", "gift", "cheer", "follow", "raid"]) {
      assert(eventKinds.includes(kind), "sub-goal state records " + kind + " events");
    }
    assert(sgState.state.total >= 5 && sgState.state.supporters.includes("viewer"), "sub-goal goal and supporter state advances from Twitch events");

    const usage = await desktop.rpc("usage.read", {});
    assert(usage.snapshot && typeof usage.snapshot.calls_this_run === "number" && usage.snapshot.max_calls_per_run > 0, "usage.read reports local budget snapshot");
    assert(usage.budget && typeof usage.budget.max_calls_per_run === "number", "usage.read reports budget limits");
    assert(Array.isArray(usage.entries), "usage.read reports ledger entries");

    const fixtureSource = join(repoRoot, "e2e", "fixtures", "outward-denied");
    const fixtureDest = join(desktop.profile, "workspace", "goofs", "outward-denied");
    mkdirSync(fixtureDest, { recursive: true });
    cpSync(fixtureSource, fixtureDest, { recursive: true });
    const validation = await desktop.rpc("goofs.validate", { goofId: "outward-denied" });
    assert(validation.ok === true && validation.status === "ready", "the outward-denied fixture validates");
    const denied = await desktop.rpc("instances.create", { goofId: "outward-denied", id: "denied" });
    await desktop.rpc("instances.start", { instanceId: "denied" });
    const journalBefore = (await desktop.rpc("obs.status", {})).journal.length;
    for (const [name, expected] of [["obs", "obs.scene.switch"], ["obs-read", "obs.state.read"], ["tts", "tts.speak"], ["llm", "llm.complete"]]) {
      const result = await desktop.rpc("instances.event", { instanceId: "denied", event: { type: "custom", name, payload: {} } });
      assert(result.state.denied === true && result.state.mode === name && result.state.error.length > 0, "ungranted " + name + " binding is denied and caught by the goof");
      assert(result.effects.length === 0, "a denied " + name + " call produces no host effect");
      assert(result.state.error.toLowerCase().includes("denied"), "the error message names the denial for " + name + ": " + result.state.error);
    }
    assertEqual((await desktop.rpc("obs.status", {})).journal.length, journalBefore, "a denied OBS binding does not touch the studio journal");
    const usageAfter = await desktop.rpc("usage.read", {});
    assertEqual(usageAfter.entries.length, usage.entries.length, "denied outward calls do not record usage");
    assert(denied.id === "denied" && sg.id === "sg", "instances remain addressable");

    const usageBeforeByok = await desktop.rpc("usage.read", {});
    const byokKey = "test-byok-key";
    const llmKey = "test-loopback-llm-key";
    const llm = await desktop.rpc("integrations.llm.complete", {
      mode: "byok", prompt: "hello vendor", system: "be brief", vendor: "openai",
      baseUrl: vendorUrl, apiKey: llmKey, model: "fake-model", maxOutputTokens: 32,
    });
    assert(llm.text === "vendor says hello" && llm.model === "fake-model", "BYOK llm.complete returns the fake vendor text");
    assert(llm.usage && llm.usage.input_units > 0 && llm.usage.output_units > 0, "BYOK llm.complete returns vendor usage");
    const llmHit = vendorHits.find((hit) => hit.url.endsWith("/chat/completions"));
    assert(llmHit && llmHit.authorization === "Bearer " + llmKey, "BYOK llm.complete authenticates to the local vendor with the synthetic test key");
    assert(llmHit.body.includes("hello vendor"), "BYOK llm.complete sends the prompt to the local vendor");
    const secrets = JSON.parse(readFileSync(join(desktop.profile, "secrets.json"), "utf8"));
    assert(!JSON.stringify(secrets).includes(llmKey), "loopback synthetic LLM key is not persisted to the profile FileSecretStore");
    assert(JSON.stringify(secrets).includes(byokKey), "the stored usage BYOK key remains in the profile FileSecretStore");

    const spoken = await desktop.rpc("integrations.tts.speak", {
      mode: "byok", text: "hello speech", vendor: "openai", baseUrl: vendorUrl, apiKey: byokKey,
      voice: "alloy", model: "tts-1",
    });
    assert(spoken.chars === "hello speech".length && spoken.audioBytes === Buffer.byteLength(fakeAudio), "BYOK tts.speak returns audio bytes and character count");
    assert(Buffer.from(spoken.audioBase64, "base64").toString("utf8") === fakeAudio, "BYOK tts.speak returns the local vendor audio");
    const ttsHit = vendorHits.find((hit) => hit.url.endsWith("/audio/speech"));
    assert(ttsHit && ttsHit.authorization === "Bearer " + byokKey && ttsHit.body.includes("hello speech"), "BYOK tts.speak authenticates and sends the phrase to the local vendor");

    const localRoot = join(desktop.profile, "tts");
    mkdirSync(join(localRoot, "piper", "espeak-ng-data"), { recursive: true });
    mkdirSync(join(localRoot, "models", "piper-lessac-medium"), { recursive: true });
    const fakePiper = join(localRoot, "piper", "piper");
    writeFileSync(fakePiper, "#!/bin/sh\nout=\"\"\nwhile [ \"$#\" -gt 0 ]; do\n  if [ \"$1\" = \"-f\" ]; then out=\"$2\"; shift 2; else shift; fi\ndone\ncat >/dev/null\nprintf 'RIFF-local-wav' > \"$out\"\n");
    chmodSync(fakePiper, 0o755);
    writeFileSync(join(localRoot, "models", "piper-lessac-medium", "en_US-lessac-medium.onnx"), "fake-model");
    writeFileSync(join(localRoot, "models", "piper-lessac-medium", "en_US-lessac-medium.onnx.json"), "{}");
    const catalog = await desktop.rpc("tts.catalog", {});
    assert(catalog.models.some((model) => model.id === "piper-lessac-medium" && model.installed && model.inApp), "tts.catalog reports the installed Piper model");
    assert(catalog.models.some((model) => model.id === "kokoro-82m" && !model.inApp && model.downloadUrl.includes("huggingface.co")), "tts.catalog carries external download links");
    const used = await desktop.rpc("tts.use", { modelId: "piper-lessac-medium" });
    assert(used.mode === "local" && used.activeModel === "piper-lessac-medium", "tts.use selects an installed model");
    const localSpoken = await desktop.rpc("integrations.tts.speak", { text: "hello local" });
    assert(localSpoken.mode === "local" && localSpoken.model === "piper-lessac-medium" && localSpoken.mime === "audio/wav", "local tts.speak uses the installed Piper model");
    assert(Buffer.from(localSpoken.audioBase64, "base64").toString("utf8") === "RIFF-local-wav", "local tts.speak returns the engine WAV bytes");
    await desktop.rpc("settings.set", { key: "integration.tts.mode", value: "managed" });

    const usageAfterByok = await desktop.rpc("usage.read", {});
    assert(usageAfterByok.entries.length > usageBeforeByok.entries.length, "BYOK calls add local usage ledger entries");
    assert(usageAfterByok.snapshot.calls_this_run >= usageBeforeByok.snapshot.calls_this_run + 2, "BYOK calls increment the run call counter");
    assert(usageAfterByok.snapshot.settled_units > usageBeforeByok.snapshot.settled_units, "BYOK calls settle local usage units");
    assert(usageAfterByok.entries.some((entry) => entry.operation === "llm.complete" && String(entry.kind).toLowerCase() === "settle"), "llm usage is settled in the local ledger");
    assert(usageAfterByok.entries.some((entry) => entry.operation === "tts.speak" && String(entry.kind).toLowerCase() === "settle"), "tts usage is settled in the local ledger");
    assert(!JSON.stringify(usageAfterByok.entries).includes(byokKey), "BYOK key never enters the usage ledger");
    assert(!existsSync(join(desktop.profile, "usage.jsonl")), "the usage ledger is stored in usage_local, not a jsonl file");

    const vendorOrigin = vendorUrl.replace(/\/v1$/, "");
    const vendorReport = await desktop.rpc("usage.vendor", {
      vendor: "openai", account: "local", baseUrl: vendorOrigin, hours: 1,
    });
    assert(vendorReport.report.source === "VendorApi" && vendorReport.report.input_units === 21 && vendorReport.report.output_units === 9 && vendorReport.report.requests === 2, "the vendor usage adapter reads the OpenAI usage api with the stored BYOK key");
    const usageHit = vendorHits.find((hit) => hit.url.includes("/organization/usage/completions"));
    assert(usageHit && usageHit.authorization === "Bearer " + byokKey, "the vendor usage call authenticates with the local BYOK key");
    const fallbackReport = await desktop.rpc("usage.vendor", {
      vendor: "openai", account: "local", baseUrl: vendorUrl + "/missing", hours: 1,
    });
    assert(fallbackReport.report.source === "LocalEstimate" && fallbackReport.report.output_units > 0, "the vendor usage reader falls back to the local settled count when the vendor api fails");

    await desktop.rpc("settings.set", { key: "integration.llm.budget", value: "1" });
    const budgetLoaded = await desktop.rpc("usage.read", {});
    assert(budgetLoaded.budget.llm_units === 1, "the settings budget is loaded into the usage ledger");
    const hitsAfterUI = vendorHits.length;
    const uiBudgetDenied = await desktop.rpc("llm.complete", {
      mode: "byok", prompt: "over the configured budget", baseUrl: vendorUrl, apiKey: llmKey,
    }).then(() => null, (error) => error);
    assert(uiBudgetDenied && uiBudgetDenied.code === "budget_exceeded", "the saved UI budget denies a call over the configured limit");
    assertEqual(vendorHits.length, hitsAfterUI, "a call denied by the saved UI budget never reaches the vendor");
    await desktop.rpc("settings.set", { key: "integration.llm.budget", value: "0" });
    const budgetCleared = await desktop.rpc("usage.read", {});
    assert(budgetCleared.budget.llm_units == null, "clearing the budget removes the limit");

    const hitsAfterSuccess = vendorHits.length;
    const budgetDenied = await desktop.rpc("llm.complete", {
      mode: "byok", prompt: "this cannot fit", baseUrl: vendorUrl, apiKey: llmKey, maxUnits: 1,
    }).then(() => null, (error) => error);
    assert(budgetDenied && budgetDenied.code === "budget_exceeded", "local budget denies an over-budget LLM call");
    const ttsBudgetDenied = await desktop.rpc("tts.speak", {
      mode: "byok", text: "blocked", baseUrl: vendorUrl, apiKey: byokKey, maxUnits: 1,
    }).then(() => null, (error) => error);
    assert(ttsBudgetDenied && ttsBudgetDenied.code === "budget_exceeded", "local budget denies an over-budget TTS call");
    const runDenied = await desktop.rpc("llm.complete", {
      mode: "byok", prompt: "run limit", baseUrl: vendorUrl, apiKey: llmKey, maxCallsPerRun: 1,
    }).then(() => null, (error) => error);
    assert(runDenied && runDenied.code === "run_limit_reached", "local run limit denies another LLM call");
    assertEqual(vendorHits.length, hitsAfterSuccess, "denied LLM/TTS calls never reach the vendor");
  } finally {
    if (vendorServer) await new Promise((resolve) => vendorServer.close(resolve));
    await desktop.close();
  }

  const persistProfile = mkdtempSync(join(tmpdir(), "goofs-obs-journal-"));
  let first = null;
  let second = null;
  try {
    first = await startDesktop({ profile: persistProfile });
    await first.rpc("obs.connect", { writeMode: "Live" });
    const applied = await first.rpc("obs.write", { operation: "scene.switch", target: "Break" });
    assert(applied.result === "Applied", "the OBS journal persistence setup applies");
    const count = (await first.rpc("obs.status", {})).journal.length;
    await first.close({ keepProfile: true });
    first = null;
    second = await startDesktop({ profile: persistProfile });
    const status = await second.rpc("obs.status", {});
    assert(status.journal.length >= count && status.journal.some((entry) => entry.operation === "scene.switch" && entry.after === "Break" && entry.reverted === false), "the OBS revert journal persists across restart");
    const reverted = await second.rpc("obs.revert", { index: 0 });
    assert(reverted.reverted === true && reverted.result === "Applied" && reverted.entry.reverted === false, "a persisted OBS write reverts after restart");
    const afterRevert = await second.rpc("obs.status", {});
    assert(afterRevert.journal.some((entry) => entry.id === reverted.entry.id && entry.reverted === true), "the persisted journal marks the reverted write");
  } finally {
    if (first) await first.close({ keepProfile: true });
    if (second) await second.close({ keepProfile: true });
    rmSync(persistProfile, { recursive: true, force: true });
  }

  const obsConfigDir = mkdtempSync(join(tmpdir(), "goofs-obs-config-"));
  const obsConfigPath = join(obsConfigDir, "plugin_config", "obs-websocket", "config.json");
  const obsLogDir = join(obsConfigDir, "logs");
  const obsLogPath = join(obsLogDir, "2026-01-01 00-00-00.txt");
  mkdirSync(join(obsConfigDir, "plugin_config", "obs-websocket"), { recursive: true });
  mkdirSync(obsLogDir, { recursive: true });
  writeFileSync(obsConfigPath, JSON.stringify({
    first_load: false,
    server_enabled: false,
    server_port: 4455,
    alerts_enabled: false,
    auth_required: true,
    server_password: "existing-obs-password",
  }));
  writeFileSync(obsLogPath, [
    "Info: ==== Streaming Start ===============================================",
    "Info: ==== Recording Start ===============================================",
    "Info: ==== Virtual Camera Start ==========================================",
  ].join("\n") + "\n");
  let obsDesktop = null;
  try {
    obsDesktop = await startDesktop({
      env: { GOOFS_OBS_CONFIG_DIR: obsConfigDir, GOOFS_OBS_RUNNING: "1" },
    });
    const detected = await obsDesktop.rpc("obs.detect", {});
    assert(detected.configFound === true && detected.configEnabled === false && detected.configError === null, "obs.detect reads the local OBS config");
    assert(detected.running === true && detected.outputsKnown === true, "obs.detect reports the running OBS and known outputs");
    assert(detected.streaming === true && detected.recording === true && detected.virtualCamera === true, "obs.detect reads active outputs from the OBS log");
    assert(detected.connected === false, "obs.detect does not connect while the WebSocket server is off");
    const blocked = await obsDesktop.rpc("obs.restart", {}).then(() => null, (error) => error);
    assert(blocked && blocked.code === "obs_live" && blocked.message.includes("streaming") && blocked.message.includes("recording"), "obs.restart refuses while OBS is live or recording");
    assertEqual(JSON.parse(readFileSync(obsConfigPath, "utf8")).server_enabled, false, "a refused restart leaves the OBS config unchanged");
    const blockedByVirtualCamera = blocked.message.includes("virtual camera");
    assert(blockedByVirtualCamera === true, "the restart refusal names every active output");

    await obsDesktop.rpc("ui.start");
    const dashboardToggle = await waitFor(async () => {
      const snapshot = await obsDesktop.rpc("ui.snapshot", { waitMs: 150 });
      const toggle = snapshot.texts.find((item) => /^\d+ of \d+ connected$/.test(item));
      return toggle ? { snapshot, toggle } : null;
    }, { timeout: 8000, interval: 120, label: "Dashboard integrations toggle" });
    await obsDesktop.rpc("ui.click", { target: dashboardToggle.toggle });
    await waitFor(async () => {
      const snapshot = await obsDesktop.rpc("ui.snapshot", { waitMs: 150 });
      return snapshot.texts.includes("OBS settings") ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "Dashboard OBS manage jump" });
    await obsDesktop.rpc("ui.click", { target: "OBS settings" });
    const activeSnap = await waitFor(async () => {
      const snapshot = await obsDesktop.rpc("ui.snapshot", { waitMs: 150 });
      const text = snapshot.texts.join("\n");
      return snapshot.settingsPage === "OBS" && text.includes("The OBS WebSocket server is off") && text.includes("Tools > WebSocket Server Settings") ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "OBS setup help in Rune UI" });
    const activeText = activeSnap.texts.join("\n");
    assert(activeText.includes("OBS is streaming, recording, virtual camera right now"), "the OBS help warns about the active output");
    assert(!activeSnap.texts.includes("Restart OBS"), "the live OBS help hides the restart action");

    writeFileSync(obsLogPath, readFileSync(obsLogPath, "utf8") + [
      "Info: ==== Streaming Stop ================================================",
      "Info: ==== Recording Stop ===============================================",
      "Info: ==== Virtual Camera Stop ===========================================",
    ].join("\n") + "\n");
    const idle = await obsDesktop.rpc("obs.detect", {});
    assert(idle.streaming === false && idle.recording === false && idle.virtualCamera === false && idle.outputsKnown === true, "obs.detect sees the idle OBS outputs");
    await obsDesktop.rpc("ui.click", { target: "Check again" });
    const restartSnap = await waitFor(async () => {
      const snapshot = await obsDesktop.rpc("ui.snapshot", { waitMs: 150 });
      return snapshot.texts.includes("Restart OBS") ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "Restart OBS action after outputs stop" });
    assert(restartSnap.texts.join("\n").includes("OBS is running. Restart it to apply the setting"), "the idle OBS help explains the restart");

    await obsDesktop.rpc("ui.click", { target: "Restart OBS" });
    const onlineSnap = await waitFor(async () => {
      const snapshot = await obsDesktop.rpc("ui.snapshot", { waitMs: 150 });
      const text = snapshot.texts.join("\n");
      return text.includes("online") && text.includes("Scene") && !snapshot.texts.includes("Restart OBS") ? snapshot : null;
    }, { timeout: 10000, interval: 150, label: "OBS online after restart" });
    assert(onlineSnap.texts.includes("OBS") && onlineSnap.settingsPage === "OBS", "the Settings OBS page shows the online card");
    const enabledConfig = JSON.parse(readFileSync(obsConfigPath, "utf8"));
    assert(enabledConfig.server_enabled === true && enabledConfig.auth_required === true, "restarting OBS enables the WebSocket server in its config");
    assertEqual(enabledConfig.server_password, "existing-obs-password", "enabling the WebSocket server keeps the existing OBS password");
    const afterRestart = await obsDesktop.rpc("obs.detect", {});
    assert(afterRestart.configEnabled === true && afterRestart.connected === true && afterRestart.state.scenes.length === 2, "obs.detect connects to the enabled OBS server");
    await obsDesktop.rpc("ui.click", { target: "Reset OBS state" });
    await waitFor(async () => {
      const snapshot = await obsDesktop.rpc("ui.snapshot", { waitMs: 150 });
      return snapshot.texts.includes("Find OBS") ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "OBS reset returns to Find OBS" });
    const resetStatus = await obsDesktop.rpc("obs.status", {});
    assert(resetStatus.online === false && resetStatus.url === "ws://127.0.0.1:4455" && resetStatus.writeMode === "Confirm", "Reset OBS state clears the connection and restores defaults");
    const resetSecrets = existsSync(join(obsDesktop.profile, "secrets.json")) ? readFileSync(join(obsDesktop.profile, "secrets.json"), "utf8") : "";
    assert(!resetSecrets.includes("existing-obs-password"), "Reset OBS state removes the stored OBS password");
    assertEqual(JSON.parse(readFileSync(obsConfigPath, "utf8")).server_enabled, true, "Reset OBS state leaves the OBS config untouched");
    await obsDesktop.rpc("ui.stop");
  } finally {
    if (obsDesktop) await obsDesktop.close();
    rmSync(obsConfigDir, { recursive: true, force: true });
  }

  const freshConfigDir = mkdtempSync(join(tmpdir(), "goofs-obs-fresh-"));
  const fakeObsBin = join(freshConfigDir, "fake-obs.sh");
  const fakeObsMarker = join(freshConfigDir, "obs-launches.log");
  writeFileSync(fakeObsBin, "#!/bin/sh\necho launched >> " + JSON.stringify(fakeObsMarker) + "\n");
  chmodSync(fakeObsBin, 0o755);
  let freshDesktop = null;
  try {
    freshDesktop = await startDesktop({
      env: {
        GOOFS_OBS_CONFIG_DIR: freshConfigDir,
        GOOFS_OBS_RUNNING: "0",
        GOOFS_OBS_BIN: fakeObsBin,
      },
    });
    const missing = await freshDesktop.rpc("obs.detect", {});
    assert(missing.configFound === false && missing.configEnabled === false && missing.running === false, "obs.detect reports a missing OBS config");
    await freshDesktop.rpc("ui.start");
    const freshToggle = await waitFor(async () => {
      const snapshot = await freshDesktop.rpc("ui.snapshot", { waitMs: 150 });
      const toggle = snapshot.texts.find((item) => /^\d+ of \d+ connected$/.test(item));
      return toggle ? { snapshot, toggle } : null;
    }, { timeout: 8000, interval: 120, label: "Fresh Dashboard integrations toggle" });
    await freshDesktop.rpc("ui.click", { target: freshToggle.toggle });
    await waitFor(async () => {
      const snapshot = await freshDesktop.rpc("ui.snapshot", { waitMs: 150 });
      return snapshot.texts.includes("OBS settings") ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "Fresh Dashboard OBS manage jump" });
    await freshDesktop.rpc("ui.click", { target: "OBS settings" });
    const setupSnap = await waitFor(async () => {
      const snapshot = await freshDesktop.rpc("ui.snapshot", { waitMs: 150 });
      return snapshot.settingsPage === "OBS" && snapshot.texts.includes("Enable WebSocket & Open OBS") ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "Enable WebSocket action with OBS closed" });
    assert(setupSnap.texts.join("\n").includes("No OBS WebSocket config was found"), "the setup explains the missing OBS config");
    await freshDesktop.rpc("ui.click", { target: "Enable WebSocket & Open OBS" });
    await waitFor(() => existsSync(fakeObsMarker), { timeout: 8000, interval: 100, label: "OBS launch after enabling" });
    const waitingSnap = await waitFor(async () => {
      const snapshot = await freshDesktop.rpc("ui.snapshot", { waitMs: 150 });
      return snapshot.texts.includes("Opening OBS...") ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "OBS opening state while waiting" });
    assert(waitingSnap.texts.join("\n").includes("The WebSocket server is enabled. Reconnecting when OBS is ready."), "the waiting state explains that OBS is opening");
    assert(!waitingSnap.texts.join("\n").includes("but OBS is not reachable"), "the waiting state hides the offline warning");
    assert(!waitingSnap.texts.includes("Check again"), "the waiting state hides the Check again action");
    const freshConfig = JSON.parse(readFileSync(join(freshConfigDir, "plugin_config", "obs-websocket", "config.json"), "utf8"));
    assert(freshConfig.server_enabled === true && freshConfig.auth_required === true, "Enable WebSocket writes an enabled OBS config");
    assert(typeof freshConfig.server_password === "string" && freshConfig.server_password.length >= 6, "Enable WebSocket generates an OBS password");
    assertEqual(readFileSync(fakeObsMarker, "utf8").trim().split("\n").length, 1, "Enable WebSocket opens OBS once");
    await freshDesktop.rpc("ui.click", { target: "Reset OBS state" });
    await waitFor(async () => {
      const snapshot = await freshDesktop.rpc("ui.snapshot", { waitMs: 150 });
      return snapshot.texts.includes("Find OBS") ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "OBS reset after waiting" });
    await freshDesktop.rpc("ui.click", { target: "Find OBS" });
    await waitFor(async () => {
      const snapshot = await freshDesktop.rpc("ui.snapshot", { waitMs: 150 });
      return snapshot.texts.includes("Open OBS") && snapshot.texts.join("\n").includes("Open OBS and the app reconnects when it is ready.") ? snapshot : null;
    }, { timeout: 8000, interval: 120, label: "Open OBS action after waiting stops" });
    await freshDesktop.rpc("ui.click", { target: "Open OBS" });
    await waitFor(() => readFileSync(fakeObsMarker, "utf8").trim().split("\n").length >= 2, { timeout: 8000, interval: 100, label: "Open OBS action launches OBS" });
    const afterEnable = await freshDesktop.rpc("obs.detect", {});
    assert(afterEnable.configEnabled === true && afterEnable.passwordSet === true && afterEnable.connected === false, "obs.detect stores the generated OBS password and waits for OBS");
    await freshDesktop.rpc("ui.stop");
  } finally {
    if (freshDesktop) await freshDesktop.close();
    rmSync(freshConfigDir, { recursive: true, force: true });
  }
}

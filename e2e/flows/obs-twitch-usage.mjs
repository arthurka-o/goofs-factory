import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDesktop, repoRoot } from "../lib/desktop.mjs";
import { assert, assertEqual, waitFor } from "../lib/util.mjs";

export default async function run() {
  const desktop = await startDesktop();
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

    const sg = await desktop.rpc("instances.create", { goofId: "sub-goal-tracker", id: "sg" });
    await desktop.rpc("instances.start", { instanceId: "sg" });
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
      assert(emitted.event && emitted.payload && emitted.payload.kind, "twitch.emit returns a normalized event and payload");
      assert(emitted.instances.includes("sg"), "twitch.emit " + kind + " reaches the sub-goal instance");
    }
    const pointsEvent = await desktop.rpc("twitch.emit", { kind: "points", user: "viewer", reward: "Hydrate", points: 250 });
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
    for (const [name, expected] of [["obs", "obs.scene.switch"], ["tts", "tts.speak"], ["llm", "llm.complete"]]) {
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
    const llm = await desktop.rpc("integrations.llm.complete", {
      prompt: "hello vendor", system: "be brief", vendor: "openai",
      baseUrl: vendorUrl, apiKey: byokKey, model: "fake-model", maxOutputTokens: 32,
    });
    assert(llm.text === "vendor says hello" && llm.model === "fake-model", "BYOK llm.complete returns the fake vendor text");
    assert(llm.usage && llm.usage.input_units > 0 && llm.usage.output_units > 0, "BYOK llm.complete returns vendor usage");
    const llmHit = vendorHits.find((hit) => hit.url.endsWith("/chat/completions"));
    assert(llmHit && llmHit.authorization === "Bearer " + byokKey, "BYOK llm.complete authenticates to the local vendor with the stored key");
    assert(llmHit.body.includes("hello vendor"), "BYOK llm.complete sends the prompt to the local vendor");
    const secrets = JSON.parse(readFileSync(join(desktop.profile, "secrets.json"), "utf8"));
    assert(JSON.stringify(secrets).includes(byokKey), "BYOK key is stored in the profile FileSecretStore");

    const spoken = await desktop.rpc("integrations.tts.speak", {
      text: "hello speech", vendor: "openai", baseUrl: vendorUrl, apiKey: byokKey,
      voice: "alloy", model: "tts-1",
    });
    assert(spoken.chars === "hello speech".length && spoken.audioBytes === Buffer.byteLength(fakeAudio), "BYOK tts.speak returns audio bytes and character count");
    assert(Buffer.from(spoken.audioBase64, "base64").toString("utf8") === fakeAudio, "BYOK tts.speak returns the local vendor audio");
    const ttsHit = vendorHits.find((hit) => hit.url.endsWith("/audio/speech"));
    assert(ttsHit && ttsHit.authorization === "Bearer " + byokKey && ttsHit.body.includes("hello speech"), "BYOK tts.speak authenticates and sends the phrase to the local vendor");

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
      prompt: "over the configured budget", baseUrl: vendorUrl, apiKey: byokKey,
    }).then(() => null, (error) => error);
    assert(uiBudgetDenied && uiBudgetDenied.code === "budget_exceeded", "the saved UI budget denies a call over the configured limit");
    assertEqual(vendorHits.length, hitsAfterUI, "a call denied by the saved UI budget never reaches the vendor");
    await desktop.rpc("settings.set", { key: "integration.llm.budget", value: "0" });
    const budgetCleared = await desktop.rpc("usage.read", {});
    assert(budgetCleared.budget.llm_units == null, "clearing the budget removes the limit");

    const hitsAfterSuccess = vendorHits.length;
    const budgetDenied = await desktop.rpc("llm.complete", {
      prompt: "this cannot fit", baseUrl: vendorUrl, apiKey: byokKey, maxUnits: 1,
    }).then(() => null, (error) => error);
    assert(budgetDenied && budgetDenied.code === "budget_exceeded", "local budget denies an over-budget LLM call");
    const ttsBudgetDenied = await desktop.rpc("tts.speak", {
      text: "blocked", baseUrl: vendorUrl, apiKey: byokKey, maxUnits: 1,
    }).then(() => null, (error) => error);
    assert(ttsBudgetDenied && ttsBudgetDenied.code === "budget_exceeded", "local budget denies an over-budget TTS call");
    const runDenied = await desktop.rpc("llm.complete", {
      prompt: "run limit", baseUrl: vendorUrl, apiKey: byokKey, maxCallsPerRun: 1,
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
}

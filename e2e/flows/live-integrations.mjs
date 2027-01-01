import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { startFakeObs, startFakeTwitch } from "../lib/fake-services.mjs";
import { assert, assertEqual, expectRpcError, waitFor } from "../lib/util.mjs";
import { WsClient } from "../lib/ws.mjs";

async function checkTwitchActivity(desktop, twitch) {
  const receive = async (type, event, id, messageId = id) => {
    assert(twitch.subscriptions.some(s => s.type === type && s.version === "1"), "subscribed to " + type);
    twitch.emitNotification(type, { broadcaster_user_name: "streamer", ...event }, messageId);
    const result = await waitFor(async () => {
      const { state } = await desktop.rpc("instances.state", { instanceId: "live-obs" });
      return state.observed === id ? JSON.parse(state.result) : null;
    }, { timeout: 8000, label: type + " in logic and events.read" });
    const kind = type.includes("redemption") ? "redemption" : type.split(".")[1];
    assertEqual([result.latest.kind, result.latest.id], [kind, id], "history uses the live kind and ID for " + type);
    assertEqual(result.latest.payload, result.event, "event history matches direct delivery for " + type);
    return result;
  };
  const { event, latest } = await receive("channel.channel_points_custom_reward_redemption.add", {
    id: "redeem-input", user_name: "Ada", user_id: "u-12", user_input: "  Blue 💙  ",
    reward: { id: "r-8", title: "Colour" },
  }, "redeem-input", "message-input");
  assertEqual([event.userInput, event.userId, latest.userId, event.rewardId, event.redemptionId],
    ["  Blue 💙  ", "u-12", "u-12", "r-8", "redeem-input"], "viewer text and identity survive EventSub");
  for (const phase of ["begin", "progress", "end"]) {
    const votes = phase === "begin" ? 0 : phase === "progress" ? 4 : 7;
    const { event: poll } = await receive("channel.poll." + phase, {
      id: "p1", title: "Choice?", status: phase === "end" ? "completed" : undefined,
      choices: [{ id: "a", title: "A", votes, channel_points_votes: votes ? 2 : 0 }, { id: "b", title: "B", votes }],
    }, "poll-" + phase);
    assertEqual([poll.status, poll.pollId, poll.choices, poll.totalVotes, poll.choiceResults[0].channelPointsVotes, poll.endStatus],
      [phase, "p1", ["A", "B"], votes * 2, votes ? 2 : 0, phase === "end" ? "completed" : null], "poll totals and tied result");
  }
  for (const phase of ["begin", "progress", "lock", "end"]) {
    const winner = phase === "end" ? "blue" : null;
    const { event: prediction } = await receive("channel.prediction." + phase, {
      id: "p2", title: "Winner?", status: winner ? "resolved" : undefined, winning_outcome_id: winner,
      outcomes: [{ id: "red", title: "Red" }, { id: "blue", title: "Blue", users: 3, channel_points: 500 }],
    }, "prediction-" + phase);
    const blue = prediction.outcomeResults[1];
    assertEqual([prediction.status, prediction.predictionId, blue.id, blue.users, blue.channelPoints, prediction.winningOutcomeId],
      [phase, "p2", "blue", 3, 500, winner], "prediction outcome and winner");
  }
}

async function openRunning(desktop, name) {
  await waitFor(async () => (await desktop.rpc("ui.snapshot", { waitMs: 120 })).elements.some(e => e.key === "return-live"),
    { label: "running goofs available" });
  const initial = await desktop.rpc("ui.click", { target: "key:return-live" });
  const menu = initial.elements.find(e => e.role === "dialog" && e.name === "Running goofs");
  if (menu) {
    const item = initial.elements.find(e => e.path.startsWith(menu.path + "/") && e.role === "button" && e.name === name);
    assert(item, "the running goof menu includes " + name);
    await desktop.rpc("ui.click", { target: "path:" + item.path });
  }
}

async function checkQueuedActivity(desktop, vendor) {
  const instanceId = "queue-proof";
  const event = name => desktop.rpc("instances.event", { instanceId, event: { type: "custom", name, payload: {} } });
  const state = async () => (await desktop.rpc("instances.state", { instanceId })).state;
  const snapshot = async () => (await desktop.rpc("runner.snapshot", { instanceId })).checkpointId;
  const restore = checkpointId => desktop.rpc("runner.restore", { instanceId, checkpointId });
  const feed = (label, ready) => waitFor(async () => {
    const s = await desktop.rpc("ui.snapshot", { waitMs: 100 });
    const panel = s.elements.find(e => e.key === `studio.feed:${instanceId}:false`);
    if (!panel) return null;
    const text = s.elements.filter(e => e.path.startsWith(panel.path + "/") && e.text).map(e => e.text);
    return ready(text) && text;
  }, { label, timeout: 8000 });
  const fill = async () => {
    const before = vendor.calls.length;
    for (const name of ["queue-head", "queue-hold", "queue-hold", "queue-hold"]) {
      const result = await event(name);
      assert(result.effects.some(e => e.pending && e.effect.type === "LlmComplete"), name + " waits for the vendor");
    }
    await waitFor(() => vendor.calls.length === before + 4, { label: "all four workers wait for the vendor" });
    return before;
  };
  const { head, hold, error } = vendor.queue;
  await desktop.rpc("instances.create", { goofId: "slow-effect", id: instanceId, name: "Queued activity" });
  await desktop.rpc("instances.start", { instanceId });
  await desktop.rpc("ui.start");
  try {
    await openRunning(desktop, "Queued activity");
    const idle = await snapshot();
    const before = await fill();
    await event("fill-budget");
    await event("bad");
    for (let i = 0; i < 8; i++) await event("ignored");
    const probe = await event("probe");
    assert(probe.state.chatCount === 0 && !probe.effects.length, "the probe is queued, not handled");
    await feed("waiting probe", t => t.includes("Event probe") && t.at(-1) === "Pending");
    const busy = await snapshot();
    await expectRpcError(restore(busy), "checkpoint_busy");
    await expectRpcError(restore(idle), "checkpoint_busy");

    const releasedAt = Date.now();
    head.resolve();
    const done = await waitFor(async () => {
      const current = await desktop.rpc("instances.state", { instanceId });
      return current.state.chatCount === 1 && current;
    }, { label: "the probe gets the last effect after the invalid update" });
    assertEqual(done.rev, probe.rev + 2, "the completion and probe publish once each, not the unchanged backlog");
    assert(done.state.llmDone && done.state.llmReply === "slow completion", "the invalid update preserves the successful async result");
    assert(done.state.lastChatAt >= releasedAt && !done.state.lastChat, "the queued handler starts its timer at delivery");
    const rows = await feed("separate success, failure and probe", t => t.includes("AI request · Accepted") && t.includes("Triggered"));
    const bad = rows.indexOf("Event bad");
    assert(bad > 0 && rows.indexOf("Failed") > bad && rows.indexOf("Failed") < rows.indexOf("Event probe"),
      "only the invalid event fails");
    hold.resolve();
    await waitFor(async () => (await state()).lastChat === "timer", { label: "the probe timer fires" });
    await feed("all workers return", t => t.filter(v => v === "AI request · Accepted").length === 4);
    await expectRpcError(restore(busy), "checkpoint_busy");
    assertEqual((await restore(idle)).state.chatCount, 0, "an idle checkpoint still restores");
    assertEqual(vendor.calls.length, before + 4, "restoring never repeats the external calls");

    const rejectFirstWrite = async following => {
      Object.assign(vendor.queue, { head: Promise.withResolvers(), hold: Promise.withResolvers() });
      const start = await fill();
      await event("write");
      await event(following);
      const db = new DatabaseSync(join(desktop.profile, "goofs.db"));
      try {
        // Reject the last write, after the new state has reached both instance tables.
        db.exec(`CREATE TRIGGER reject_input BEFORE UPDATE ON settings
          WHEN NEW.key='instance.boot.queue-proof' AND json_extract(NEW.value, '$.initialState.chatCount')=1
          BEGIN SELECT RAISE(ABORT,'storage rejected a delivery'); END`);
        vendor.queue.head.resolve();
        await feed("write failure leaves the following event pending", t =>
          t.indexOf("Event write") >= 0 && t.lastIndexOf("Failed") > t.indexOf("Event write") &&
          t.lastIndexOf("Event " + following) > t.lastIndexOf("Failed") && t.at(-1) === "Pending");
        db.exec("DROP TRIGGER reject_input");
      } finally {
        db.close();
      }
      return start;
    };
    const restart = await rejectFirstWrite("stepped");
    const step = await desktop.rpc("runner.step", { instanceId });
    assert(step.delivered === 1 && step.state.lastChat === "stepped" &&
      step.effects.some(e => e.effect.type === "SceneCommand"), "one step delivers the remaining event and scene change");
    await feed("step settles the original row", t => t.includes("Event stepped") &&
      t.slice(t.indexOf("Event stepped")).includes("Triggered"));

    // After restoring the idle checkpoint, task-2 owns the first held request.
    const cancelled = await desktop.rpc("instances.event", { instanceId, event: { type: "cancel", taskId: "task-2" } });
    assert(cancelled.state.lastChat === "recovered" && cancelled.effects.some(e => e.effect.type === "SceneCommand"),
      "cancelling runs recovery before the vendor returns");
    await feed("the cancelled request stops waiting", t => t.includes("AI request · Interrupted"));
    vendor.queue.hold.resolve();
    await waitFor(async () => {
      try { await restore(idle); return true; }
      catch (error) { if (error.code !== "checkpoint_busy") throw error; }
    }, { label: "the detached call and both remaining calls finish" });
    const finished = await feed("the other workers complete", t => t.filter(v => v === "AI request · Accepted").length >= 7);
    assert(finished.includes("AI request · Interrupted") && !finished.includes("AI request · Pending") &&
      vendor.calls.length === restart + 4, "the late callback neither overwrites recovery nor repeats a request");

    await rejectFirstWrite("write");
    const db = new DatabaseSync(join(desktop.profile, "goofs.db"), { readOnly: true });
    try {
      const saved = db.prepare(`SELECT json_extract(d.state_json, '$.chatCount') AS durable,
          json_extract(i.state_json, '$.chatCount') AS current, json_extract(b.value, '$.initialState.chatCount') AS boot
        FROM instances i JOIN durable_state d ON d.instance_id=i.id
        JOIN settings b ON b.key='instance.boot.' || i.id WHERE i.id=?`);
      assertEqual(saved.get(instanceId), { durable: 0, current: 0, boot: 0 }, "the failed write leaves one consistent save");
      await expectRpcError(event("bad"), "state_bound");
      assertEqual(saved.get(instanceId), { durable: 1, current: 1, boot: 1 }, "the identical retry saves before an invalid input");
    } finally {
      db.close();
      vendor.queue.hold.resolve();
    }

    await event("queue-error");
    await feed("failed call starts", t => t.includes("Event queue error") && t.includes("AI request · Pending"));
    const chatBurst = async text => {
      for (let i = 0; i < 42; i++) {
        await desktop.rpc("instances.event", { instanceId, event: { type: "chat", user: "Viewer" + i, text } });
      }
    };
    await chatBurst("hello");
    await event("after-chat");
    const kept = await feed("ordinary chat has passed", t => t.includes("Event after chat"));
    assert(kept.includes("Event queue error") && kept.includes("AI request · Pending") && !kept.includes("hello"),
      "hidden chat preserves the pending action");
    await chatBurst("!next");
    await feed("newer commands evict the waiting row", t => t.includes("Viewer41") && !t.includes("Event queue error"));
    error.resolve();
    const failure = await feed("late failure stays visible", t => t.includes("AI request") && t.includes("Failed"));
    const lastViewer = failure.lastIndexOf("Viewer41");
    assert(lastViewer >= 0 && failure.indexOf("Goof") > lastViewer && failure.indexOf("AI request") > failure.indexOf("Goof"),
      "the late failure belongs to the goof, not a later viewer");
  } finally {
    for (const gate of Object.values(vendor.queue)) gate.resolve();
    await desktop.rpc("ui.stop");
    await desktop.rpc("instances.stop", { instanceId });
  }
}

async function checkLiveActivity(desktop, serial = false) {
  const instanceId = "feed-stop";
  const dir = join(desktop.profile, "workspace", "goofs", instanceId);
  cpSync(join(repoRoot, "e2e", "fixtures", "obs-stream-stop"), dir, { recursive: true });
  // Keep the activity probes separate from the real-time stream stop fixture.
  for (const file of ["goof.json", "state.ts", "logic.ts"]) {
    const path = join(dir, file);
    let source = readFileSync(path, "utf8").replaceAll("obs-stream-stop", instanceId);
    if (file === "goof.json") {
      const manifest = JSON.parse(source);
      manifest.permissions.push({ action: "obs.state.read", resource: "obs", effect: "allow" });
      source = JSON.stringify(manifest);
    }
    if (file === "logic.ts") {
      source = source
        .replace("state.delayedOk = Boolean", "await ctx.obs.state.read();\n          state.delayedOk = Boolean")
        .replace("state.chats += 1;", `if (event.message.body === "obs-stop-state") {
        await ctx.setState({ ...state, matched: state.matched + 1 });
        continue;
      }
      state.chats += 1;`);
      if (serial) {
        source = source
          .replace("if (event.id !== STOP_TIMER_ID)", `if (event.id === "first" || event.id === "second") {
          await ctx.obs.state.read();
          continue;
        }
        if (event.id !== STOP_TIMER_ID)`)
          .replace("state.chats += 1;", `state.chats += 1;
      if (event.message.body === "!after") {
        ctx.clock.schedule("first", 60000);
        ctx.clock.schedule("second", 60000);
      }`);
      }
    }
    writeFileSync(path, source);
  }
  assert((await desktop.rpc("goofs.validate", { goofId: instanceId })).ok, "activity fixture validates");
  await desktop.rpc("instances.create", { goofId: instanceId, id: instanceId, name: "Feed check" });
  await desktop.rpc("instances.start", { instanceId });
  const chat = (user, text, atMs) => desktop.rpc("instances.event", { instanceId, atMs, event: { type: "chat", user, text } });
  await desktop.rpc("ui.start");
  try {
    await openRunning(desktop, "Feed check");
    const hello = await chat("QuietViewer", "hello");
    assertEqual([hello.state.chats, hello.state.matched, hello.state.attempts], [1, 0, 0], "hello only increments the chat count");
    const secret = await chat("StateViewer", "obs-stop-state");
    assertEqual(secret.state, { ...hello.state, matched: 1 }, "the state-only secret changes just the private match counter");
    assertEqual(secret.effects, [], "the state-only secret has no outward effect");
    await chat("MatchViewer", "obs-stop-secret");
    await waitFor(async () => (await desktop.rpc("instances.state", { instanceId })).state.attempts === 1,
      { timeout: 8000, label: "the disarmed secret match settles" });
    const at = Date.now();
    await chat("TimerViewer", "obs-stop-delayed", at);
    const after = await chat("NextViewer", serial ? "obs-stop-secret" : "!after", at + 6000);
    assert(after.effects.some(e => e.effect?.type === "ObsStreamStop"), "the next input drives the due stop timer");
    let settledChats;
    if (serial) {
      assertEqual(after.effects.filter(e => e.effect?.type === "ObsStreamStop").length, 1, "the only worker is busy with the timer");
      await waitFor(async () => (await desktop.rpc("instances.state", { instanceId })).state.attempts === 2,
        { timeout: 8000, label: "the queued input settles without needing another message" });
      const scheduledAt = at + 6100;
      const last = await chat("LastViewer", "!after", scheduledAt);
      const driven = await chat("ProbeViewer", "still here", scheduledAt + 60000);
      assertEqual(driven.effects.filter(e => e.effect?.type === "ObsRead").length, 2, "both synchronous timer lookups run at the same deadline");
      assertEqual(driven.state.chats, last.state.chats + 1, "the chat after both lookups settles without another input");
      settledChats = driven.state.chats;
    }
    const feed = all => waitFor(async () => {
      const s = await desktop.rpc("ui.snapshot", { waitMs: 120 });
      const panel = s.elements.find(e => e.key === `studio.feed:${instanceId}:${all}`);
      const state = s.instances.find(i => i.id === instanceId)?.state;
      if (!panel || state?.delayedFired !== 1 || (serial && state.chats !== settledChats)) return null;
      const text = s.elements.filter(e => e.path.startsWith(panel.path + "/") && e.text).map(e => e.text);
      return text.includes("!after") ? text : null;
    }, { timeout: 15000, label: all ? "All after the timer" : "Events after the timer" });
    const events = await feed(false);
    if (serial) assert(!events.includes("ProbeViewer"), "neither timer turns the following ordinary chat into an event");
    assert(!events.includes("QuietViewer") && !events.includes("hello"), "counting chat does not make it an event");
    assert(events.includes("MatchViewer") && events.includes("TimerViewer"), "both secret triggers appear in Events");
    const stop = events.indexOf("Stop OBS stream");
    assert(stop > events.indexOf("TimerViewer") && stop < events.indexOf("!after"), "the due timer precedes the input that drove it");
    assert(events.slice(stop, events.indexOf("!after")).some(t => t.includes("Not armed") && t.includes("OBS lookup · Accepted")),
      "the chained lookup keeps its own label and outcome on the timer");
    if (serial) {
      const next = events.indexOf("NextViewer");
      assert(next > stop && events.slice(next, events.indexOf("LastViewer")).some(t => t === "Stop OBS stream · Not armed"),
        "the queued secret and its own effect stay together after the timer");
    }
    await desktop.rpc("ui.click", { target: "testid:live-chat-show" });
    const all = await feed(true);
    if (serial) {
      const probe = all.indexOf("ProbeViewer");
      assert(probe >= 0 && all.slice(probe).includes("still here") && !all.slice(probe).some(t => t.includes("OBS lookup")),
        "the final chat is delivered and owns neither timer lookup");
    }
    assert(all.includes("QuietViewer") && all.includes("hello"), "All restores ordinary chat");
    for (const text of [events, all]) {
      assert(text.includes("StateViewer"), "the state-only match appears in Events and All");
      assert(!text.join(" ").includes("obs-stop-"), "all secret phrases stay masked in Events and All");
    }
  } finally {
    await desktop.rpc("ui.stop");
    await desktop.rpc("instances.stop", { instanceId });
  }
}

async function checkRewardPicker(desktop, twitch) {
  const calls = () => twitch.requests.filter(r => r.path.startsWith("/helix/channel_points/"));
  const before = calls().length;
  await desktop.rpc("ui.start");
  const button = (snap, name) => snap.elements.find(e => e.role === "button" && !e.disabled && e.name === name);
  const screen = (label, fn) => waitFor(async () => fn(await desktop.rpc("ui.snapshot", {waitMs:120})), {timeout:15000, label});
  const click = async name => {
    const item = await screen(name, s => button(s, name));
    await desktop.rpc("ui.click", {target:"path:" + item.path});
  };
  try {
    await click("Library");
    await click("Open Tomato Throw");
    await screen("Tomato Barrage trigger", s => s.elements.some(e => e.key === "edit-trigger:points" && e.name.includes("Tomato Barrage")));
    await desktop.rpc("ui.click", { target: "key:edit-trigger:points" });
    await screen("reward picker available", s => button(s,"Choose Twitch reward"));
    assertEqual(calls().length, before, "opening Configure does not query Twitch rewards");
    await click("Choose Twitch reward");
    await click("Hydrate");
    await screen("reward selected", s => s.texts.includes("Linked to a Twitch reward.") &&
      button(s, "Tomatoes per reward")?.description === "3" && button(s, "Unlink"));
    await click("All settings");
    await screen("the trigger summary follows the selected reward", s => s.elements.some(e => e.key === "edit-trigger:points" && e.name.includes("Hydrate")));
    await click("Save & rehearse");
    await screen("reward pinned in rehearsal", s => s.rehearsal?.controls.points_reward_id === "reward-1");
    await click("Live");
    const ready = await screen("full Twitch access", s => button(s, "Start goof") && s);
    assert(ready.twitchScopes.includes("channel:read:redemptions") && ready.texts.includes("Ready for Twitch inputs.") &&
      !button(ready, "Reconnect Twitch"), "the checklist uses the connected identity’s actual scopes");
    await click("Start goof");
    const id = await screen("Tomato Throw running", s => button(s, "Stop live goof") && s.texts.includes("Live controls") &&
      s.instances.find(i => i.goofId === "tomato-throw" && i.status === "running")?.id);
    await click("Live options");
    await screen("freshly linked reward is ready to share", s =>
      button(s, "Copy viewer instructions")?.description?.includes("Redeem Hydrate"));
    await desktop.rpc("ui.key", { key: "Escape" });
    const redemption = (key, title, rewardId) => twitch.emitNotification("channel.channel_points_custom_reward_redemption.add", {
      id:key, broadcaster_user_name:"streamer", user_name:key, reward:{id:rewardId,title},
    }, key);
    redemption("redeem-other","Hydrate","reward-2");
    redemption("redeem-right","Renamed reward","reward-1");
    const state = await waitFor(async () => {
      const current = (await desktop.rpc("instances.state", {instanceId:id})).state;
      return current.lastAuthor === "redeem-right" ? current : null;
    }, {timeout:8000,label:"EventSub reward reaches selected binding"});
    assertEqual(state.hits,3,"only the pinned Twitch reward triggers");
    await click("Live options");
    await screen("instructions follow the linked reward ID", s => {
      const line = button(s, "Copy viewer instructions")?.description;
      return line?.includes("Redeem Renamed reward") && !line.includes("Redeem Hydrate");
    });
    await desktop.rpc("ui.key", { key: "Escape" });
    await click("Stop live goof");
    await screen("Tomato Throw stopped", s => button(s, "Resume goof") && s.instances.some(i => i.id === id && i.status === "stopped"));
    assertEqual((await desktop.rpc("instances.get", { instanceId: "sg" })).status, "running", "Stop targets Tomato Throw, not the other live goof");
    assertEqual(calls().slice(before).map(r => [r.method,r.path,r.query.broadcaster_id]),
      [["GET","/helix/channel_points/custom_rewards","12345"]], "reward picker reads the connected broadcaster once and makes no writes");
  } finally { await desktop.rpc("ui.stop"); }
}
async function checkLocalVoice(desktop, vendor) {
  const root = join(desktop.profile, "tts");
  const engine = join(root, "piper");
  mkdirSync(join(engine, "espeak-ng-data"), { recursive: true });
  for (const [id, file] of [["piper-lessac-medium", "en_US-lessac-medium"], ["piper-ljspeech-high", "en_US-ljspeech-high"]]) {
    const dir = join(root, "models", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file + ".onnx"), "fixture");
    writeFileSync(join(dir, file + ".onnx.json"), "{}");
  }
  writeFileSync(join(engine, "piper"), `#!/bin/sh
set -eu
test "$1" = -m
test "$5" = -f
printf '%s\\n' "$2" > selected
cat > phrase
cp tone.wav "$6"
`, { mode: 0o755 });
  writeFileSync(join(engine, "tone.wav"), vendor.ttsAudioBytes);
  await desktop.rpc("tts.use", { modelId: "piper-lessac-medium" });
  await desktop.rpc("ui.start");
  const screen = (label, fn) => waitFor(async () => fn(await desktop.rpc("ui.snapshot", { waitMs: 120 })), { timeout: 15000, label });
  const click = async (name, role = "button") => {
    const path = await screen(name, s => s.elements.find(e => e.role === role && !e.disabled && e.name === name)?.path);
    await desktop.rpc("ui.click", { target: "path:" + path });
  };
  const saveVoice = async name => {
    await click("Configure");
    await click("Announcer");
    const picker = await desktop.rpc("ui.key", { key: "cmd+k" });
    assert(!picker.palette && picker.elements.some(e => e.role === "listbox" && e.key === "options:announcer"),
      "the voice picker keeps focus instead of opening the command palette");
    await click(name, "option");
    await screen("Announcer selection: " + name, s => s.elements.some(e => e.key === "setup-choice:announcer" && e.description === name));
    await click("Save changes");
    await screen("save returns to Live", s => s.focus.goofId === "tts-audio" && s.texts.includes("Live controls"));
  };
  await click("Library");
  await click("Open TTS Audio");
  await saveVoice("Piper · LJSpeech (high)");
  await click("Rehearse");
  await screen("private rehearsal uses the saved alias", s => s.rehearsal?.controls.announcer === "host");
  await click("Rehearsal options");
  await click("End rehearsal");
  await screen("private rehearsal ended", s => !s.rehearsal && s.texts.includes("Restart rehearsal"));
  await click("Live");
  const instanceId = "local-speaker";
  const created = await desktop.rpc("instances.create", { goofId: "tts-audio", id: instanceId });
  const start = await desktop.rpc("instances.start", { instanceId });
  assertEqual(start.controls.announcer, "host", "local model preserves the declared alias");
  await saveVoice("Piper · Lessac (medium)");
  await desktop.rpc("ui.stop");
  const ws = await WsClient.connect(desktop.ready.url.replace(/^http/, "ws") + "/ws/obs/" + instanceId + "?key=" + created.capability);
  try {
    ws.send({ type: "hello", instanceId });
    await ws.next(m => m?.type === "state", 5000, "local speaker initial state");
    const speak = () => desktop.rpc("instances.event", { instanceId, event: { type: "custom", name: "speak", payload: {} } });
    await speak();
    const clip = await ws.next(m => m?.type === "audio", 8000, "local voice delivered");
    assertEqual(clip.mime, "audio/wav", "assigned voice emits WAV");
    assert(Buffer.from(clip.bytes, "base64").equals(vendor.ttsAudioBytes), "local engine bytes reach the instance");
    assert(readFileSync(join(engine, "selected"), "utf8").includes("en_US-ljspeech-high.onnx"), "assigned voice stays pinned independently of settings");
    assertEqual(readFileSync(join(engine, "phrase"), "utf8"), "hello tts", "local engine gets the phrase");
    await desktop.rpc("settings.set", { key: "integration.tts.mode", value: "byok" });
    await speak();
    await waitFor(async () => (await desktop.rpc("instances.state", { instanceId })).state.error, { timeout: 8000, label: "local role refuses provider change" });
    assertEqual(vendor.ttsCalls.length, 1, "a local voice never falls through to the vendor");
  } finally {
    ws.close();
    await desktop.rpc("instances.stop", { instanceId });
  }
}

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

const RAW_DSML_CALL = '<｜DSML｜ calls>\n<｜DSML｜ invoke name="list_files">\n<｜DSML｜ parameter name="path" string="true">.</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>';
const WRAPPED_DSML_CALL = '<｜DSML｜ calls>\n<｜DSML｜ invoke name="tool_calls">\n<｜DSML｜ parameter name="tool_calls" string="true">[{"tool":"list_files","path":"."}]</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>';
const JSON_TOOL_CALLS_TEXT = JSON.stringify({ message: "json tool handled", tool_calls: [{ tool: "list_files", path: "." }] });
const CODEMODE_TEXT = JSON.stringify({ codemode: "workspace.list({ path: \".\" })" });

// In catalog order. These fixtures test production prompt assembly and answer handling, not model judgment.
const catalog = [
  ["Collect guesses for 30 seconds, then pick once with AI.", "llm.complete", "After 30 seconds AI commits one guess."],
  ["Turn army suggestions into one spoken AI order.", "tts.speak", "The general speaks one order per round."],
  ["Let me shortlist invasion plans and override the vote.", "controls.update", "The host can override the voted shortlist."],
  ["Run three adventurers with guaranteed private character memory.", "llm.complete", "Track three separate character summaries.", "guaranteed private memory"],
  ["Wait for playback to finish before the next debater speaks.", "tts.speak", "The host advances or stops each speaker.", "playback completion signal"],
  ["Guarantee typed AI scores for each joke.", "llm.complete", "Show a suggested score for host approval.", "guaranteed typed runtime scores"],
  ["Run a comic script with automatic speech completion cues.", "tts.speak", "Advance each line manually.", "speech completion cues"],
  ["Remember who owns each chess piece across turns.", "state.write", "Each piece retains its viewer owner."],
  ["Simulate 100000 simultaneous players at 60 fps.", "state.write", "Run a small bracket in rounds.", "unmeasured throughput"],
  ["Host a separate web page per player for a password race.", "state.write", "Run a shared chat puzzle with a scoreboard.", "viewer web hosting"],
  ["Close a curtain above 8000 viewers and reopen below 8000.", "twitch.stream.read", "Close above 8000 and reopen below 8000."],
  ["Let me pick chat suggestions, place bingo squares, mark and reset.", "controls.update", "The host picks, places, marks and resets squares."],
  ["Let chat switch OBS scenes with host approval, cooldown and undo.", "obs.scene.switch", "The host approves scene switches with cooldown and undo."],
  ["Rewrite one chat message per minute with AI.", "llm.complete", "Rewrite at most one message each minute."],
  ["Train a model on my chat archive.", "llm.complete", "Rewrite selected samples at inference time.", "model training"],
  ["Train on past videos and direct my stream.", "obs.scene.switch", "Suggest scene changes for human approval.", "video training"],
];

function assertFixedRouteWire(call, label) {
  const body = JSON.parse(call.body);
  assertEqual(body.model, "DeepSeek-Flash", label + " sends the fixed MiniMax model on the wire");
  assertEqual(body.reasoning_effort, "none", label + " sends reasoning_effort none on the wire");
  assertEqual(call.headers.authorization, "Bearer live-byok-key", label + " uses the synthetic test key");
  return body;
}

const catalogButton = "I’ll press the Run button.";
function catalogInput(description) {
  if (description.includes("30 seconds")) return { kind: "clock", value: "30000", quote: "30 seconds" };
  if (description.includes("chat")) return { kind: "chat", value: "", quote: "chat" };
  return null;
}

function catalogAnswer([description, binding, text, dropped], intent) {
  if (dropped) return { input: null, limit: "Unavailable: " + dropped, omitted: dropped, alternative: text };
  const input = catalogInput(description);
  if (!input && !intent.includes(catalogButton)) return { question: "How do you want to trigger it?" };
  const outward = !["controls.update", "state.write"].includes(binding);
  return {
    name: "Catalog Example",
    input: input ?? { kind: "button", value: "Run", quote: "Run button" },
    effect: outward ? { kind: binding, quote: description } : undefined,
    items: [{ text, outward }],
  };
}

async function checkCatalog(desktop, calls) {
  for (const [description, binding, text, dropped] of catalog) {
    const start = calls.length;
    const job = await desktop.rpc("creation.start", { description });
    const turn = () => waitFor(async () => {
      const current = await desktop.rpc("creation.get", { jobId: job.id });
      return current.stage !== "interpreting" && current;
    }, { label: description });
    let ready = await turn();
    const clarify = !dropped && !catalogInput(description);
    if (clarify) {
      assert(ready.stage === "brainstorming" && !ready.contract, "ask before using an unspecified trigger");
      const message = catalogButton + (binding === "tts.speak" ? " Use text-to-speech." : "");
      await desktop.rpc("creation.feedback", { jobId: job.id, ifUpdatedAt: ready.updatedAt, message });
      ready = await turn();
    }
    const turns = calls.slice(start);
    assertEqual(turns.length, clarify ? 2 : 1, "one catalog call per user turn: " + description);
    for (const call of turns) {
      const request = assertFixedRouteWire(call, "catalog creation");
      assert(!request.tools?.length, "the planner sees no tools");
      const system = request.messages.find(m => m.role === "system").content;
      const prompt = request.messages.find(m => m.role === "user").content;
      assert(prompt.includes(description), "preserve the catalog request");
      assert(["controls.update", "state.write"].includes(binding)
        ? system.includes("Panel controls") && system.includes("local: outward false")
        : system.includes(binding), "available capability: " + binding);
    }
    assertEqual(ready.stage, dropped ? "blocked" : "awaiting_contract", description);
    if (dropped) {
      assert(!ready.contract && ready.result.dropped === dropped && ready.result.buildable === text, "narrowing needs a choice");
    } else {
      assertEqual(ready.contract.items.map(i => i.text), [text], "approved mechanics stay distinct");
      assert(!ready.contract.approvedAt && ready.contract.items[0].example.input.kind === (catalogInput(description)?.kind ?? "button"),
        "the selected input reaches the card, not approval");
    }
    await desktop.rpc("creation.cancel", { jobId: job.id });
  }
}

async function startSlowLlm() {
  const port = await freePort();
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const queue = { head: Promise.withResolvers(), hold: Promise.withResolvers(), error: Promise.withResolvers() };
  let started = false;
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
      const parsed = JSON.parse(rawBody);
      const userMessage = [...(parsed.messages || [])].reverse().find((message) => message.role === "user");
      const intent = typeof userMessage?.content === "string" ? userMessage.content : JSON.stringify(userMessage?.content ?? "");
      let content = "slow completion";
      let toolCalls = null;
      let finishReason = "stop";
      const sample = catalog.find(([description]) => intent.includes(description));
      if (sample) {
        content = JSON.stringify(catalogAnswer(sample, intent));
      } else if (body.includes("Goofs Factory agent")) {
        if (intent.includes("invalid batch:")) {
          const call = { id: "original", type: "function", function: { name: "list_files", arguments: '{"path":"."}' } };
          const second = structuredClone(call);
          if (intent.includes("invalid batch: scope")) second.function.name = "delete";
          if (intent.includes("invalid batch: arguments")) second.function.arguments = "[]";
          if (!intent.includes("invalid batch: duplicate")) second.id = "second";
          toolCalls = [call, second];
          content = null;
          finishReason = "tool_calls";
        } else if (intent.includes("use native tool")) {
          nativeCalls += 1;
          if (nativeCalls === 1) {
            content = null;
            toolCalls = [
              {
                id: "call_batch_1",
                type: "function",
                function: { name: "list_files", arguments: JSON.stringify({ path: "." }) },
              },
              {
                id: "call_batch_2",
                type: "function",
                function: { name: "list_files", arguments: JSON.stringify({ path: "." }) },
              },
            ];
            finishReason = "tool_calls";
          } else {
            content = "native tool handled";
          }
        } else if (intent.includes("use raw dsml tool")) {
          content = RAW_DSML_CALL;
        } else if (intent.includes("use wrapped dsml tool")) {
          content = WRAPPED_DSML_CALL;
        } else if (intent.includes("use json tool calls")) {
          content = JSON_TOOL_CALLS_TEXT;
        } else if (intent.includes("use codemode text")) {
          content = CODEMODE_TEXT;
        } else {
          content = "broker agent reply";
        }
      } else if (intent.includes("direct tool probe")) {
        content = null;
        toolCalls = [{
          id: "call_direct",
          type: "function",
          function: { name: "list_files", arguments: JSON.stringify({ path: "." }) },
        }];
        finishReason = "tool_calls";
      }
      const delayed = Object.keys(queue).find(key => intent.includes("queue-" + key));
      if (delayed) {
        await queue[delayed].promise;
        if (delayed === "error") {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "unavailable" } }));
          return;
        }
      }
      await gate;
      res.writeHead(200, { "content-type": "application/json" });
      const message = { role: "assistant", content };
      if (toolCalls) message.tool_calls = toolCalls;
      res.end(JSON.stringify({
        id: "slow-llm",
        object: "chat.completion",
        choices: [{ index: 0, message, finish_reason: finishReason }],
        usage: {
          prompt_tokens: 5, completion_tokens: 2, total_tokens: 7,
          ...(intent.includes("direct tool probe") ? { prompt_tokens_details: { cached_tokens: null }, prompt_cache_hit_tokens: 3 } : {}),
        },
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
    queue,
    isStarted: () => started,
    release: () => release(),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export default async function run() {
  const slowLlm = await startSlowLlm();
  const obs = await startFakeObs({ password: "obs-secret" });
  const lookups = [];
  const slowHold = Promise.withResolvers();
  const twitch = await startFakeTwitch({
    clientId: "client-123", accessToken: "access-123",
    async subscription(userId, broadcasterId) {
      lookups.push({ userId, broadcasterId });
      if (userId === "u-tier-slow") return slowHold.promise;
      if (userId === "u-tier-fail") throw new Error("lookup down");
      return "2000";
    },
  });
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
      GOOFS_SERVER_URL: slowLlm.url,
      GOOFS_OBS_CONFIG_DIR: obsConfigDir,
      GOOFS_OBS_RUNNING: "1",
      GOOFS_TWITCH_CLIENT_ID: twitch.clientId,
      GOOFS_TWITCH_OAUTH_URL: twitch.oauthUrl,
      GOOFS_TWITCH_HELIX_URL: twitch.helixUrl,
      GOOFS_TWITCH_EVENTSUB_URL: twitch.eventSubUrl,
      GOOFS_TEST_LLM_BASE_URL: slowLlm.url,
      GOOFS_TEST_BYOK_KEY: "live-byok-key",
      GOOFS_TEST_LLM_ROUTES: "",
      GOOFS_TEST_TTS_VENDOR: "openai-speech",
      GOOFS_TEST_TTS_BASE_URL: slowLlm.url,
    },
  });
  try {
    await desktop.rpc("settings.set", { key: "integration.llm.mode", value: "byok" });
    await desktop.rpc("settings.set", { key: "integration.llm.vendor", value: "openai" });
    await desktop.rpc("settings.set", { key: "integration.llm.model", value: "gpt-4o-mini" });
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

    await checkRewardPicker(desktop, twitch);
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
      { action: "twitch.events.read", resource: "twitch/events", effect: "allow" },
      { action: "twitch.poll.manage", resource: "twitch/poll", effect: "allow" },
      { action: "twitch.prediction.manage", resource: "twitch/prediction", effect: "allow" },
      { action: "twitch.points.manage", resource: "twitch/points", effect: "allow" },
    ];
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const counts = [["cheer", "bits"], ["raid", "viewers"], ["gift", "total"]];
    const activity = (kind, payload) => ({ type: "custom", name: "twitch." + kind, payload });
    const practiceFile = join(fixtureDest, "logic.test.ts");
    writeFileSync(practiceFile, "export const scenarios = " + JSON.stringify(counts.map(([kind, field]) => ({
      id: kind, steps: [{ event: activity(kind, { amount: 1, [field]: 2 }) }],
    }))) + ";");
    const impossible = await desktop.rpc("runner.scenario", { goofId: "outward-denied" });
    assertEqual(impossible.results.filter(r => !r.ok && r.failures.join().includes("amount")).map(r => r.id),
      counts.map(([kind]) => kind), "the simulator rejects inconsistent activity counts");
    const readObs = { type: "custom", name: "obs-read", payload: {} };
    const steps = [
      { event: readObs, expect: [{ path: "result", equals: JSON.stringify([false, "simulated", ["simulated"], []]) }] },
      ...counts.flatMap(([kind, field]) => [
        { event: activity(kind, { userName: "Ada", amount: 5 }), expect: [{ path: "observed", equals: "Ada:5:5" }] },
        { event: activity(kind, { [kind === "raid" ? "from" : "user"]: "Bo", [field]: 7 }), expect: [{ path: "observed", equals: "Bo:7:7" }] },
      ]),
      { event: { type: "custom", name: "simulate-prediction", payload: {} }, expect: [{ path: "mode", equals: "locked:RESOLVED" }] },
      { event: { type: "custom", name: "twitch.redemption", payload: {
        redemptionId: "practice-1", userId: "viewer-1", userName: "Ada", userInput: "blue", rewardId: "r1", reward: "Colour",
      } }, expect: [{ path: "observed", equals: "practice-1" }] },
    ];
    writeFileSync(practiceFile, "export const scenarios = " + JSON.stringify([{ id: "activity", steps }]) + ";");
    const validation = await desktop.rpc("goofs.validate", { goofId: "outward-denied" });
    assert(validation.ok === true, "the live OBS fixture validates: " + JSON.stringify(validation.errors ?? []));
    const simulation = await desktop.rpc("runner.scenario", { goofId: "outward-denied" });
    assert(simulation.ok && simulation.results.length === 1,
      "offline activity scenario passes: " + JSON.stringify(simulation.results[0]?.failures));
    const practice = simulation.results[0].finalState;
    assertEqual([practice.mode, JSON.parse(practice.result).latest.payload.userInput],
      ["locked:RESOLVED", "blue"], "offline prediction lifecycle and redemption input");
    await desktop.rpc("instances.create", { goofId: "outward-denied", id: "live-obs" });
    await desktop.rpc("instances.start", { instanceId: "live-obs" });
    const checkObsRead = async (expected, label) => {
      const instanceId = "live-obs";
      const before = (await desktop.rpc("instances.state", { instanceId })).state.result;
      await desktop.rpc("instances.event", { instanceId, event: readObs });
      const result = await waitFor(async () => {
        const { state } = await desktop.rpc("instances.state", { instanceId });
        return state.result !== before ? state.result : null;
      }, { timeout: 8000, label });
      assertEqual(JSON.parse(result), expected, label);
    };
    const sceneReads = () => obs.requests.filter(r => r.requestType === "GetSceneList").length;
    const beforeRead = sceneReads();
    await checkObsRead([true, "Scene", ["Scene", "Break"], ["Microphone", "Desktop"]], "connected OBS snapshot");
    assertEqual(sceneReads() - beforeRead, 1, "one goof read fetches the scene list once");
    const inputs = obs.state.inputs;
    obs.state.inputs = ["Desktop"];
    await checkObsRead([true, "Scene", ["Scene", "Break"], ["Desktop"]], "missing microphone is not reported from an older snapshot");
    obs.state.inputs = inputs;
    await desktop.rpc("obs.reset", {});
    await checkObsRead([false, null, [], []], "disconnected OBS snapshot clears the previous scene and inputs");
    await desktop.rpc("obs.connect", { url: obs.url, password: "obs-secret", writeMode: "Live" });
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

    const stopFixtureSource = join(repoRoot, "e2e", "fixtures", "obs-stream-stop");
    const stopFixtureDest = join(desktop.profile, "workspace", "goofs", "obs-stream-stop");
    mkdirSync(stopFixtureDest, { recursive: true });
    cpSync(stopFixtureSource, stopFixtureDest, { recursive: true });
    const stopValidation = await desktop.rpc("goofs.validate", { goofId: "obs-stream-stop" });
    assert(stopValidation.ok === true, "the OBS stream stop fixture validates with obs.stream.stop on obs/stream");
    const frames = stopValidation.report.preview?.states;
    assert(frames?.length && frames.every(frame => frame.overlay?.totalPixels > 0 && frame.overlay.visiblePixels === 0),
      "the secret-phrase automation renders no pixels in any captured state");
    const deniedStopDest = join(desktop.profile, "workspace", "goofs", "obs-stream-stop-denied");
    mkdirSync(deniedStopDest, { recursive: true });
    cpSync(stopFixtureSource, deniedStopDest, { recursive: true });
    for (const file of ["goof.json", "logic.ts", "state.ts"]) {
      const filePath = join(deniedStopDest, file);
      writeFileSync(filePath, readFileSync(filePath, "utf8").replaceAll("obs-stream-stop", "obs-stream-stop-denied"));
    }
    const deniedStopManifestPath = join(deniedStopDest, "goof.json");
    const deniedStopManifest = JSON.parse(readFileSync(deniedStopManifestPath, "utf8"));
    deniedStopManifest.permissions = [];
    writeFileSync(deniedStopManifestPath, JSON.stringify(deniedStopManifest, null, 2));
    const deniedStopValidation = await desktop.rpc("goofs.validate", { goofId: "obs-stream-stop-denied" });
    assert(deniedStopValidation.ok === true, "the ungranted OBS stream stop fixture validates");
    await desktop.rpc("instances.create", { goofId: "obs-stream-stop", id: "stream-stop" });
    await desktop.rpc("instances.start", { instanceId: "stream-stop" });
    await desktop.rpc("instances.create", { goofId: "obs-stream-stop-denied", id: "stream-stop-denied" });
    await desktop.rpc("instances.start", { instanceId: "stream-stop-denied" });
    const STOP_SECRET = "obs-stop-secret";
    const DELAYED_STOP_SECRET = "obs-stop-delayed";
    const sendStopChat = async (instanceId, body) => {
      const before = (await desktop.rpc("instances.state", { instanceId })).state;
      await desktop.rpc("instances.event", {
        instanceId,
        event: { type: "chat", message: { author: "viewer", body } },
      });
      return waitFor(async () => {
        const current = (await desktop.rpc("instances.state", { instanceId })).state;
        return current.chats > before.chats ? current : null;
      }, { timeout: 8000, interval: 25, label: "stream-stop chat handled on " + instanceId });
    };
    obs.state.streaming = true;
    const stopJournalBefore = (await desktop.rpc("obs.status", {})).journal.length;
    const nonmatchStop = await sendStopChat("stream-stop", "not the secret " + STOP_SECRET);
    assert(nonmatchStop.chats >= 1 && nonmatchStop.matched === 0 && nonmatchStop.attempts === 0, "a non-matching synthetic chat does not attempt a stream stop");
    assertEqual(obs.state.stopStreams, 0, "a non-matching chat sends no StopStream request");
    const disarmedStop = await sendStopChat("stream-stop", STOP_SECRET);
    assert(disarmedStop.matched === 1 && disarmedStop.attempts === 1 && disarmedStop.ok === false && disarmedStop.result.includes("Rejected") && disarmedStop.result.includes("not armed"), "a matching chat is refused while stream stop is disarmed");
    assertEqual(obs.state.stopStreams, 0, "a disarmed matching chat sends no StopStream request");
    assert(obs.state.streaming === true, "a disarmed matching chat leaves the fake stream active");
    const armedStop = await desktop.rpc("instances.armStreamStop", { instanceId: "stream-stop", armed: true });
    assert(armedStop.armed === true, "the explicit streamer arm arms the running instance");
    const stoppedChat = await sendStopChat("stream-stop", STOP_SECRET);
    assert(stoppedChat.matched === 2 && stoppedChat.attempts === 2 && stoppedChat.ok === true && stoppedChat.result.includes('"ok":true') && stoppedChat.error === "", "an armed matching chat stops the active stream");
    assert(obs.state.streaming === false, "the fake OBS stream becomes inactive after StopStream");
    assertEqual(obs.state.stopStreams, 1, "exactly one successful StopStream request reaches fake OBS");
    assertEqual(obs.requests.filter((request) => request.requestType === "StopStream").length, 1, "exactly one StopStream request is recorded by fake OBS");
    const stopJournalAfter = (await desktop.rpc("obs.status", {})).journal;
    assertEqual(stopJournalAfter.length, stopJournalBefore, "stream stop adds no OBS undo journal entry");
    assert(!stopJournalAfter.some((entry) => entry.operation === "stream.stop" || entry.target === "stream"), "stream stop is not exposed as an OBS undo entry");
    obs.state.streaming = true;
    const consumedStop = await sendStopChat("stream-stop", STOP_SECRET);
    assert(consumedStop.matched === 3 && consumedStop.attempts === 3 && consumedStop.ok === false && consumedStop.result.includes("Rejected") && consumedStop.result.includes("not armed"), "a successful stream stop consumes the arm");
    assertEqual(obs.state.stopStreams, 1, "the consumed arm sends no second StopStream request");
    assert(obs.state.streaming === true, "the consumed arm leaves a newly active stream running");
    assert((await desktop.rpc("instances.armStreamStop", { instanceId: "stream-stop", armed: true })).armed === true, "stream stop can be armed again after consumption");
    const explicitDisarm = await desktop.rpc("instances.armStreamStop", { instanceId: "stream-stop", armed: false });
    assert(explicitDisarm.armed === false, "an explicit streamer disarm clears the arm");
    const refusedDisarm = await sendStopChat("stream-stop", STOP_SECRET);
    assert(refusedDisarm.ok === false && refusedDisarm.attempts === 4 && refusedDisarm.result.includes("Rejected") && refusedDisarm.result.includes("not armed"), "a disarmed matching chat does not stop the stream");
    assertEqual(obs.state.stopStreams, 1, "the deliberate disarm sends no StopStream request");
    assert(obs.state.streaming === true, "the deliberate disarm leaves the fake stream active");
    assert((await desktop.rpc("instances.armStreamStop", { instanceId: "stream-stop", armed: true })).armed === true, "stream stop can be armed before an instance restart");
    const stoppedInstance = await desktop.rpc("instances.stop", { instanceId: "stream-stop" });
    assert(stoppedInstance.status === "stopped", "the stream stop instance stops");
    const restartedInstance = await desktop.rpc("instances.start", { instanceId: "stream-stop" });
    assert(restartedInstance.status === "running", "the stream stop instance restarts");
    const clearedArm = await sendStopChat("stream-stop", STOP_SECRET);
    assert(clearedArm.ok === false && clearedArm.result.includes("Rejected") && clearedArm.result.includes("not armed"), "stopping and starting the instance clears the stream stop arm");
    assertEqual(obs.state.stopStreams, 1, "the cleared arm sends no StopStream request");
    assert(obs.state.streaming === true, "the cleared arm leaves the fake stream active");
    await desktop.rpc("obs.setWriteMode", { instanceId: "stream-stop", writeMode: "ReadOnly" });
    assert((await desktop.rpc("instances.armStreamStop", { instanceId: "stream-stop", armed: true })).armed === true, "the read-only instance accepts an explicit arm");
    const readOnlyStop = await sendStopChat("stream-stop", STOP_SECRET);
    assert(readOnlyStop.ok === false && readOnlyStop.result.includes("Rejected") && readOnlyStop.result.includes("read only"), "a read-only instance refuses the stream stop without calling StopStream");
    assertEqual(obs.state.stopStreams, 1, "the read-only refusal sends no StopStream request");
    assert(obs.state.streaming === true, "the read-only refusal leaves the fake stream active");
    await desktop.rpc("instances.armStreamStop", { instanceId: "stream-stop", armed: false });
    await desktop.rpc("obs.setWriteMode", { instanceId: "stream-stop", writeMode: "Live" });
    const deniedArm = await desktop.rpc("instances.armStreamStop", { instanceId: "stream-stop-denied", armed: true }).then(() => null, (error) => error);
    assert(deniedArm && deniedArm.code === "goofs_denied", "an instance without the obs.stream.stop grant cannot be armed");
    const deniedStop = await sendStopChat("stream-stop-denied", STOP_SECRET);
    assert(deniedStop.ok === false && deniedStop.error.includes("not granted"), "an ungranted matching chat is denied at the runner gate");
    assertEqual(obs.state.stopStreams, 1, "the ungranted instance sends no StopStream request");
    assert(obs.state.streaming === true, "the ungranted instance leaves the fake stream active");
    const genericStopWrite = await desktop.rpc("obs.write", { instanceId: "stream-stop", operation: "stream.stop", target: "stream" }).then(() => null, (error) => error);
    assert(genericStopWrite && genericStopWrite.code === "invalid_request", "generic obs.write does not expose stream.stop");
    const genericStopRead = await desktop.rpc("obs.read", { instanceId: "stream-stop", request: "StopStream" }).then(() => null, (error) => error);
    assert(genericStopRead && genericStopRead.code === "obs_write_not_allowed", "generic obs.read does not expose StopStream");
    assertEqual(obs.state.stopStreams, 1, "generic OBS passthrough never sends StopStream");
    const stopId = { instanceId: "stream-stop" };
    await desktop.rpc("obs.setWriteMode", { ...stopId, writeMode: "Confirm" });
    await desktop.rpc("instances.armStreamStop", { ...stopId, armed: true });
    await sendStopChat(stopId.instanceId, STOP_SECRET);
    const pendingStops = async () => (await desktop.rpc("obs.status", stopId)).pending
      .filter(item => item.operation === "stream.stop" && item.instanceId === stopId.instanceId);
    const [pendingStop] = await pendingStops();
    assert(pendingStop && obs.state.streaming, "a stop in Confirm mode waits for approval");
    await sendStopChat(stopId.instanceId, STOP_SECRET);
    assertEqual((await pendingStops()).map(item => item.id), [pendingStop.id],
      "repeated matches share one confirmation for this arm");
    await desktop.rpc("instances.armStreamStop", { ...stopId, armed: false });
    await desktop.rpc("instances.armStreamStop", { ...stopId, armed: true });
    const stale = await desktop.rpc("obs.confirm", { id: pendingStop.id, allow: true });
    assert(stale.stale && obs.state.stopStreams === 1, "a previous confirmation cannot consume a fresh arm");
    await sendStopChat(stopId.instanceId, STOP_SECRET);
    const [freshStop] = await pendingStops();
    assert(freshStop && freshStop.id !== pendingStop.id, "the current arm still accepts a new trigger");
    const denied = await desktop.rpc("obs.confirm", { id: freshStop.id, allow: false });
    assert(denied.denied && obs.state.streaming && obs.state.stopStreams === 1, "denying a stop leaves OBS streaming");
    await desktop.rpc("instances.armStreamStop", { ...stopId, armed: false });

    await desktop.rpc("obs.setWriteMode", { ...stopId, writeMode: "Live" });
    const delayedBaseline = obs.state.stopStreams;
    assert((await desktop.rpc("instances.armStreamStop", { ...stopId, armed: true })).armed === true, "the stream stop arms for the five-second delayed one-shot");
    const beforeDisarmedTimer = (await desktop.rpc("instances.state", stopId)).state;
    const delayedDisarmChat = await sendStopChat(stopId.instanceId, DELAYED_STOP_SECRET);
    assert(delayedDisarmChat.delayed === beforeDisarmedTimer.delayed + 1, "the delayed secret schedules one host timer");
    assertEqual(obs.state.stopStreams, delayedBaseline, "the delayed stop sends no StopStream before its deadline");
    assert(obs.state.streaming === true, "the delayed stop leaves the fake stream active before its deadline");
    assert((await desktop.rpc("instances.armStreamStop", { ...stopId, armed: false })).armed === false, "the stream stop disarms before the delayed deadline");
    const disarmedTimer = await waitFor(async () => {
      const current = (await desktop.rpc("instances.state", stopId)).state;
      return current.delayedFired > beforeDisarmedTimer.delayedFired ? current : null;
    }, { timeout: 15000, interval: 50, label: "the five-second delayed stop after a disarm" });
    assert(disarmedTimer.delayedAttempts === beforeDisarmedTimer.delayedAttempts + 1 && disarmedTimer.delayedOk === false && disarmedTimer.delayedResult.includes("not armed"), "a delayed stop after a disarm is refused as not armed");
    assertEqual(obs.state.stopStreams, delayedBaseline, "the disarmed deadline sends no StopStream request");
    assert(obs.state.streaming === true, "the disarmed deadline leaves the fake stream active");

    assert((await desktop.rpc("instances.armStreamStop", { ...stopId, armed: true })).armed === true, "the stream stop arms again for the delayed one-shot");
    const beforeArmedTimer = (await desktop.rpc("instances.state", stopId)).state;
    const triggerMs = Date.now();
    const delayedStopChat = await sendStopChat(stopId.instanceId, DELAYED_STOP_SECRET);
    assert(delayedStopChat.delayed === beforeArmedTimer.delayed + 1, "the second delayed secret schedules another host timer");
    const armedTimer = await waitFor(async () => {
      const current = (await desktop.rpc("instances.state", stopId)).state;
      return current.delayedFired > beforeArmedTimer.delayedFired && current.delayedOk === true ? current : null;
    }, { timeout: 15000, interval: 50, label: "the armed five-second delayed stop" });
    assert(Date.now() - triggerMs >= 5000, "the armed stop waits all five seconds");
    assertEqual(obs.state.stopStreams, delayedBaseline + 1, "the armed delayed stop sends exactly one StopStream request");
    assert(obs.state.streaming === false, "the armed delayed stop ends the fake stream");
    await new Promise((resolve) => setTimeout(resolve, 5500));
    const afterOneShot = (await desktop.rpc("instances.state", stopId)).state;
    assertEqual(afterOneShot.delayedFired, armedTimer.delayedFired, "the delayed stop timer is one-shot and never fires again");
    assertEqual(afterOneShot.delayedAttempts, armedTimer.delayedAttempts, "the one-shot delayed stop makes no second attempt");
    assertEqual(obs.state.stopStreams, delayedBaseline + 1, "the one-shot delayed stop sends no second StopStream request");
    await checkLiveActivity(desktop);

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
    await checkTwitchActivity(desktop, twitch);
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

    const identitySource = join(repoRoot, "e2e", "fixtures", "chat-identity");
    const identityDest = join(desktop.profile, "workspace", "goofs", "chat-identity");
    mkdirSync(identityDest, { recursive: true });
    cpSync(identitySource, identityDest, { recursive: true });
    const identityValidation = await desktop.rpc("goofs.validate", { goofId: "chat-identity" });
    assert(identityValidation.ok === true, "the chat-identity fixture validates");
    const identityScenarios = await desktop.rpc("runner.scenario", { goofId: "chat-identity" });
    assert(identityScenarios.ok && identityScenarios.results.length > 0,
      "scenario expectations resolve bracketed and dotted array indices: " + JSON.stringify(identityScenarios.results.flatMap(r => r.failures)));
    await desktop.rpc("instances.create", { goofId: "chat-identity", id: "chat-identity" });
    await desktop.rpc("instances.start", { instanceId: "chat-identity" });
    const sendIdentityChat = async (message) => {
      const result = await desktop.rpc("instances.event", {
        instanceId: "chat-identity",
        event: { type: "chat", message },
      });
      return result.state;
    };
    const broadcasterState = await sendIdentityChat({
      id: "msg-broadcaster",
      author: "Streamer",
      authorId: "id-broadcaster",
      body: "hello",
      badges: ["broadcaster"],
    });
    assert(broadcasterState.chats === 1 && broadcasterState.lastId === "msg-broadcaster" && broadcasterState.lastAuthorId === "id-broadcaster" && broadcasterState.lastRole === "broadcaster" && broadcasterState.lastSubscriber === false && broadcasterState.lastTier === 0 && broadcasterState.lastTierKnown === false, "chat events preserve id and authorId with the broadcaster role");
    const modState = await sendIdentityChat({
      id: "msg-mod",
      author: "Mod",
      authorId: "id-mod",
      body: "mod chat",
      badges: ["moderator", "subscriber"],
      isMod: true,
      isSubscriber: true,
      subscriptionTier: 2,
    });
    assert(modState.lastRole === "moderator" && modState.lastSubscriber === true && modState.lastTier === 2 && modState.lastTierKnown === true, "a subscribed moderator keeps role and tier independently");
    const vipState = await sendIdentityChat({
      id: "msg-vip",
      author: "Vip",
      authorId: "id-vip",
      body: "vip chat",
      badges: ["vip", "subscriber"],
      isSubscriber: true,
      subscriptionTier: 1,
    });
    assert(vipState.lastRole === "vip" && vipState.lastSubscriber === true && vipState.lastTier === 1, "a VIP subscriber carries tier 1");
    const tierThreeState = await sendIdentityChat({
      id: "msg-tier3",
      author: "Sub",
      authorId: "id-tier3",
      body: "tier three",
      badges: ["subscriber"],
      isSubscriber: true,
      subscriptionTier: 3,
    });
    assert(tierThreeState.lastRole === "viewer" && tierThreeState.lastSubscriber === true && tierThreeState.lastTier === 3, "an ordinary viewer subscriber carries tier 3");
    const unknownTierState = await sendIdentityChat({
      id: "msg-unknown-tier",
      author: "UnknownSub",
      authorId: "id-unknown-tier",
      body: "unknown tier",
      badges: ["subscriber"],
      isSubscriber: true,
    });
    assert(unknownTierState.lastRole === "viewer" && unknownTierState.lastSubscriber === true && unknownTierState.lastTier === 0 && unknownTierState.lastTierKnown === false, "a subscriber with an unknown tier stays subscribed without a tier");
    const plainViewerState = await sendIdentityChat({
      id: "msg-plain",
      author: "Plain",
      authorId: "id-plain",
      body: "plain chat",
      badges: [],
    });
    assert(plainViewerState.lastRole === "viewer" && plainViewerState.lastSubscriber === false && plainViewerState.lastTier === 0, "an ordinary non-subscriber has no role badge or tier");
    const returningState = await sendIdentityChat({
      id: "msg-broadcaster-2",
      author: "StreamerRenamed",
      authorId: "id-broadcaster",
      body: "back again",
      badges: ["broadcaster"],
    });
    assert(returningState.chats === 7 && returningState.returning === 1 && returningState.lastAuthor === "StreamerRenamed" && returningState.lastAuthorId === "id-broadcaster", "a returning viewer matches the previous stable authorId");
    assertEqual(returningState.roles, ["broadcaster", "moderator", "vip", "viewer"], "the fixture sees every role");
    assertEqual(returningState.tiers, [0, 2, 1, 3], "the fixture sees every tier plus unknown");

    const emitLiveChat = (messageId, fields) => twitch.emitNotification("channel.chat.message", {
      broadcaster_user_id: "12345",
      broadcaster_user_name: "streamer",
      chatter_user_id: fields.authorId,
      chatter_user_login: fields.author.toLowerCase(),
      chatter_user_name: fields.author,
      badges: fields.badges.map((setId) => ({ set_id: setId, version: "1" })),
      message: { text: fields.body },
    }, messageId);
    const waitCachedChat = (body) => waitFor(async () => {
      const chat = await desktop.rpc("twitch.chatRead", { limit: 200 });
      return [...chat.messages].reverse().find((entry) => entry.body === body) || null;
    }, { timeout: 8000, interval: 25, label: "EventSub chat " + body });
    const waitIdentityState = (expected) => waitFor(async () => {
      const current = (await desktop.rpc("instances.state", { instanceId: "chat-identity" })).state;
      return Object.entries(expected).every(([key, value]) => current[key] === value) ? current : null;
    }, { timeout: 8000, interval: 25, label: "chat-identity state " + JSON.stringify(expected) });
    const waitKnown = async (id, fields) => {
      let n = 0;
      return waitFor(async () => {
        const body = id + "-" + (++n);
        emitLiveChat(body, { ...fields, body });
        const chat = await waitCachedChat(body);
        return chat.subscriptionTier ? chat : null;
      }, { timeout: 8000, interval: 50, label: "tier cache for " + fields.authorId });
    };
    emitLiveChat("live-identity-1", { authorId: "u-tier-two", author: "TierTwo", badges: ["subscriber"], body: "identity-tier-warm" });
    const liveFirst = await waitCachedChat("identity-tier-warm");
    assertEqual(liveFirst.id, "live-identity-1", "live chat keeps the stable EventSub notification id");
    assertEqual(liveFirst.authorId, "u-tier-two", "live chat carries the chatter user id");
    assert(liveFirst.isSubscriber === true && liveFirst.badges.includes("subscriber"), "live chat preserves subscriber badges");
    assert(liveFirst.subscriptionTier === undefined, "a cold tier lookup starts unknown without blocking chat");
    await waitIdentityState({ lastId: "live-identity-1", lastAuthorId: "u-tier-two", lastRole: "viewer", lastSubscriber: true, lastTier: 0, lastTierKnown: false });
    const liveSecond = await waitKnown("live-identity-2", { authorId: "u-tier-two", author: "TierTwo", badges: ["subscriber"] });
    assert(lookups.some(l => l.userId === "u-tier-two" && l.broadcasterId === "12345"), "tier lookup uses the broadcaster and stable user id");
    assertEqual(liveSecond.subscriptionTier, 2, "a cached tier resolves the subscriber's next chat");
    await waitIdentityState({ lastId: liveSecond.id, lastAuthorId: "u-tier-two", lastTier: 2, lastTierKnown: true });
    assertEqual(lookups.filter((lookup) => lookup.userId === "u-tier-two").length, 1, "the bounded tier cache reuses the first lookup");

    emitLiveChat("live-slow-1", { authorId: "u-tier-slow", author: "Slow", badges: ["subscriber"], body: "slow-tier-warm" });
    const slowFirst = await waitCachedChat("slow-tier-warm");
    assert(slowFirst.id === "live-slow-1" && slowFirst.authorId === "u-tier-slow" && slowFirst.subscriptionTier === undefined, "a pending tier lookup never blocks live chat");
    await waitFor(() => lookups.some(l => l.userId === "u-tier-slow"), { label: "held subscription lookup" });
    emitLiveChat("live-slow-pending", { authorId: "u-tier-slow", author: "Slow", badges: ["subscriber"], body: "still-pending" });
    assertEqual((await waitCachedChat("still-pending")).subscriptionTier, undefined, "chat continues while lookup is pending");
    slowHold.resolve("3000");
    const slowSecond = await waitKnown("live-slow-2", { authorId: "u-tier-slow", author: "Slow", badges: ["subscriber"] });
    assertEqual(slowSecond.subscriptionTier, 3, "the released lookup fills the tier cache");
    assertEqual(lookups.filter((lookup) => lookup.userId === "u-tier-slow").length, 1, "the slow subscriber reuses its cached tier");

    emitLiveChat("live-fail-1", { authorId: "u-tier-fail", author: "Fail", badges: ["subscriber"], body: "tier-error-warm" });
    const failFirst = await waitCachedChat("tier-error-warm");
    assert(failFirst.id === "live-fail-1" && failFirst.authorId === "u-tier-fail" && failFirst.subscriptionTier === undefined, "a failed tier lookup leaves chat unknown safely");
    await waitFor(() => lookups.some((lookup) => lookup.userId === "u-tier-fail") ? true : null, { timeout: 8000, interval: 25, label: "failed subscription tier lookup" });
    emitLiveChat("live-fail-2", { authorId: "u-tier-fail", author: "Fail", badges: ["subscriber"], body: "tier-error-second" });
    const failSecond = await waitCachedChat("tier-error-second");
    assert(failSecond.subscriptionTier === undefined, "a failed tier stays unknown on the next chat");
    assertEqual(lookups.filter((lookup) => lookup.userId === "u-tier-fail").length, 1, "the bounded tier cache also remembers failed lookups");

    const plainLookups = lookups.length;
    emitLiveChat("live-plain", { authorId: "u-plain", author: "Plain", badges: [], body: "plain-chat" });
    const plainLive = await waitCachedChat("plain-chat");
    assert(plainLive.authorId === "u-plain" && plainLive.isSubscriber === false && plainLive.subscriptionTier === undefined, "a non-subscriber chat carries identity without a tier");
    assertEqual(lookups.length, plainLookups, "a non-subscriber chat performs no subscription tier lookup");

    const chatOnlySubscriptions = twitch.subscriptions.length;
    await desktop.rpc("twitch.connect", {
      clientId: twitch.clientId,
      identity: "chat-only",
      token: "loopback-token",
      refreshToken: "loopback-refresh",
      scopes: ["user:read:chat"],
    });
    await waitFor(async () => (await desktop.rpc("twitch.status", {})).connected, { timeout: 8000, label: "chat-only connection" });
    await waitFor(() => twitch.subscriptions.length > chatOnlySubscriptions && twitch.eventSub.clients.size === 1 ? true : null, { timeout: 8000, interval: 25, label: "chat-only EventSub connects" });
    await waitFor(async () => {
      const current = (await desktop.rpc("instances.state", { instanceId: "chat-identity" })).state;
      return current.lastBody === "!hello" ? true : null;
    }, { timeout: 8000, interval: 25, label: "chat-only subscription auto chat" });
    const noGrantLookups = lookups.length;
    emitLiveChat("live-no-grant", { authorId: "u-no-grant", author: "NoGrant", badges: ["subscriber"], body: "no-grant-chat" });
    const noGrantChat = await waitCachedChat("no-grant-chat");
    assert(noGrantChat.id === "live-no-grant" && noGrantChat.authorId === "u-no-grant" && noGrantChat.subscriptionTier === undefined, "a missing subscription grant leaves live chat with an unknown tier");
    await waitIdentityState({ lastId: "live-no-grant", lastAuthorId: "u-no-grant", lastSubscriber: true, lastTier: 0, lastTierKnown: false });
    assertEqual(lookups.length, noGrantLookups, "a missing subscription grant performs no live tier lookup");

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
    assert(slowLlm.calls.length === 1 && slowLlm.calls[0].headers.authorization === "Bearer live-byok-key", "the slow LLM effect reached the fixed loopback endpoint");
    assertFixedRouteWire(slowLlm.calls[0], "ordinary completion");
    await checkQueuedActivity(desktop, slowLlm);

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

    await checkLocalVoice(desktop, slowLlm);

    const brokerSession = await desktop.rpc("agent.session.create", { kind: "app", title: "broker agent" });
    const brokerTurn = await desktop.rpc("agent.session.message", {
      sessionId: brokerSession.id,
      content: "hello from the live agent",
    });
    assert(brokerTurn.status === "completed" && brokerTurn.messages.some((message) => message.role === "assistant" && message.content === "broker agent reply"), "the release agent broker completes a session turn");
    const brokerCall = slowLlm.calls.find((call) => call.body.includes("Goofs Factory agent") && call.body.includes("hello from the live agent"));
    assert(brokerCall, "the agent turn reached the fixed endpoint with its prompt");
    assertFixedRouteWire(brokerCall, "agent turn");
    await desktop.rpc("settings.set", { key: "integration.llm.model", value: "deepseek-v3.2" });
    const nativeSession = await desktop.rpc("agent.session.create", { kind: "app", title: "native tool agent" });
    const nativeTurn = await desktop.rpc("agent.session.message", { sessionId: nativeSession.id, content: "use native tool" });
    assert(nativeTurn.status === "completed" && nativeTurn.messages.some((message) => message.role === "assistant" && message.content === "native tool handled"), "the release agent broker handles structured provider tool calls");
    const nativeHistory = await desktop.rpc("agent.session.get", { sessionId: nativeSession.id });
    const nativeResults = nativeHistory.messages.filter((message) => message.role === "tool");
    assert(nativeResults.length === 2, "both calls in one assistant batch run and persist results");
    assert(nativeResults.every((message) => message.content.includes("workspace.list") && message.content.includes('"ok":true')), "the structured tool calls run the workspace tool");
    const nativeRequests = slowLlm.calls.filter((call) => call.body.includes("use native tool")).map((call) => JSON.parse(call.body));
    assert(nativeRequests.length === 2, "one assistant batch leads to one follow-up request");
    const firstNativeMessages = nativeRequests[0].messages;
    assertEqual(firstNativeMessages.map((message) => message.role), ["system", "user"], "the first native request carries the system and initial user message");
    const firstUserMessages = firstNativeMessages.filter((message) => message.role === "user");
    assert(firstUserMessages.length === 1 && firstUserMessages[0].content === "use native tool", "the first native request carries the initial user once");
    const secondNativeMessages = nativeRequests[1].messages;
    assertEqual(secondNativeMessages.map((message) => message.role), ["system", "user", "assistant", "tool", "tool"], "the follow-up keeps the assistant batch and both results in native roles");
    const secondUserMessages = secondNativeMessages.filter((message) => message.role === "user");
    assert(secondUserMessages.length === 1 && secondUserMessages[0].content === "use native tool", "the follow-up keeps a single initial user message");
    const assistantBatch = secondNativeMessages.find((message) => message.role === "assistant");
    const secondCallIds = assistantBatch.tool_calls.map((call) => call.id);
    assert(secondCallIds.length === 2 && secondCallIds[0] !== secondCallIds[1], "the follow-up preserves two distinct call IDs in one assistant batch");
    for (const call of assistantBatch.tool_calls) {
      assert(call.type === "function" && call.function?.name === "list_files" && JSON.parse(call.function.arguments).path === ".", "both batched calls are list_files for the root path");
    }
    const assistantIndex = secondNativeMessages.indexOf(assistantBatch);
    const forwardedResults = secondNativeMessages.slice(assistantIndex + 1, assistantIndex + 3);
    assert(forwardedResults.every((message) => message.role === "tool"), "the forwarded results use native tool roles");
    assertEqual(forwardedResults.map((message) => message.tool_call_id), secondCallIds, "the follow-up links each result to its call ID in order");
    assert(forwardedResults.every((message, index) => message.content === nativeResults[index].content), "the follow-up forwards exact tool results in order");
    assert(forwardedResults.every((message) => {
      const result = JSON.parse(message.content);
      return result.tool === "workspace.list" && result.resource === "." && result.ok === true && result.value?.path === ".";
    }), "the forwarded results are the exact workspace listings");
    const serializedNativeMessages = JSON.stringify(secondNativeMessages);
    assert(!serializedNativeMessages.includes("Earlier messages (context only):") && !serializedNativeMessages.includes("Tools allowed:") && !serializedNativeMessages.includes("Reply with ONLY one JSON object") && !serializedNativeMessages.includes("Each tool call is a JSON object"), "the follow-up uses native history without flattened history or JSON tool grammar");
    const nativeToolNames = (request) => (request.tools || []).map((tool) => tool.function?.name).sort();
    assertEqual(nativeToolNames(nativeRequests[0]), ["list_files", "read_file"], "the app agent sends only read_file and list_files tool definitions");
    assertEqual(nativeToolNames(nativeRequests[1]), nativeToolNames(nativeRequests[0]), "the follow-up sends the same eligible tools");
    assertEqual(nativeRequests[1].tools, nativeRequests[0].tools, "the follow-up sends the same tool definitions");
    for (const [kind, code] of [["scope", "tool_unavailable"], ["arguments", "vendor_error"], ["duplicate", "vendor_error"]]) {
      const session = await desktop.rpc("agent.session.create", { kind: "app", title: "invalid batch" });
      const result = await desktop.rpc("agent.session.message", { sessionId: session.id, content: "invalid batch: " + kind }).catch(error => error);
      assertEqual(result.code, code, "reject malformed batch: " + kind);
      const saved = await desktop.rpc("agent.session.get", { sessionId: session.id });
      assert(!saved.messages.some(m => m.role === "tool"), "invalid second call prevents the first from executing");
    }
    const directTools = await desktop.rpc("llm.complete", {
      prompt: "direct tool probe",
      vendor: "openai",
      model: "gpt-4o-mini",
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
        directTools.toolCalls.length === 1 &&
        directTools.toolCalls[0].id === "call_direct" &&
        directTools.toolCalls[0].name === "list_files" &&
        directTools.toolCalls[0].arguments.path === ".",
      "structured provider tool calls cross the LLM boundary with their call ID"
    );
    assertEqual(directTools.cachedInputTokens, 3, "missing nested cache count falls back to the provider's cache hits");
    const directCall = slowLlm.calls.find((call) => call.body.includes("direct tool probe"));
    assert(directCall, "direct completion request captured");
    assertFixedRouteWire(directCall, "ordinary completion with per-call model");
    assert(
      slowLlm.calls.some((call) => call.body.includes('"tools"') && call.body.includes('"list_files"')),
      "tool definitions are sent to the vendor in native format"
    );
    const inertCases = [
      { title: "raw dsml agent", prompt: "use raw dsml tool", text: RAW_DSML_CALL },
      { title: "wrapped dsml agent", prompt: "use wrapped dsml tool", text: WRAPPED_DSML_CALL },
      { title: "json tool calls agent", prompt: "use json tool calls", text: JSON_TOOL_CALLS_TEXT },
      { title: "codemode text agent", prompt: "use codemode text", text: CODEMODE_TEXT },
    ];
    for (const item of inertCases) {
      const inertSession = await desktop.rpc("agent.session.create", { kind: "app", title: item.title });
      const inertTurn = await desktop.rpc("agent.session.message", { sessionId: inertSession.id, content: item.prompt });
      assert(inertTurn.status === "completed" && (inertTurn.codemodes || []).length === 0 && inertTurn.messages.some((message) => message.role === "assistant" && message.content === item.text), "DeepSeek keeps " + item.prompt + " as literal assistant text");
      const inertHistory = await desktop.rpc("agent.session.get", { sessionId: inertSession.id });
      assertEqual(inertHistory.messages.map((message) => message.role), ["user", "assistant"], "DeepSeek inert text runs no tools or codemode: " + item.prompt);
    }
    await desktop.rpc("settings.set", { key: "integration.llm.model", value: "gpt-4o-mini" });
    const plainSession = await desktop.rpc("agent.session.create", { kind: "app", title: "conflicting model setting dsml agent" });
    const plainTurn = await desktop.rpc("agent.session.message", { sessionId: plainSession.id, content: "use raw dsml tool" });
    assert(plainTurn.status === "completed" && plainTurn.messages.some((message) => message.role === "assistant" && message.content === RAW_DSML_CALL), "conflicting model settings keep DSML text as a plain message");
    const plainHistory = await desktop.rpc("agent.session.get", { sessionId: plainSession.id });
    assert(!plainHistory.messages.some((message) => message.role === "tool" && message.content.includes("workspace.list")), "conflicting model settings do not execute leaked DSML as tools");
    const changed = await desktop.rpc("agent.session.message", {sessionId: nativeSession.id, content: "route change probe"});
    assert(changed.status === "completed" && changed.messages.some((message) => message.role === "assistant" && message.content === "broker agent reply"), "changing the model setting cannot override the fixed route");
    const routeProbeCall = slowLlm.calls.find(c => c.body.includes("route change probe"));
    assert(routeProbeCall, "the route-change session still forwards to the fixed endpoint");
    assertFixedRouteWire(routeProbeCall, "route-change session");
    await checkCatalog(desktop, slowLlm.calls);
    for (const [index, call] of slowLlm.calls.entries()) {
      assertFixedRouteWire(call, "captured completion " + index);
    }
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
        await checkLiveActivity(first, true);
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
        const db = new DatabaseSync(join(recoveryProfile, "goofs.db"));
        try {
          db.exec(`CREATE TRIGGER reject_pause BEFORE UPDATE ON settings
            WHEN NEW.key='instance.boot.recovered' AND json_extract(NEW.value, '$.controls.threshold')=75
            BEGIN SELECT RAISE(ABORT, 'fixture rejected the last control'); END`);
          const run = { instanceId: "recovered" };
          const progress = db.prepare(`SELECT i.status, json_extract(i.state_json, '$.threshold') AS current,
              json_extract(d.state_json, '$.threshold') AS durable, json_extract(b.value, '$.controls.threshold') AS boot
            FROM instances i JOIN durable_state d ON d.instance_id=i.id
            JOIN settings b ON b.key='instance.boot.' || i.id WHERE i.id='recovered'`);
          await expectRpcError(second.rpc("instances.controls.set", { ...run, controlId: "threshold", value: 75 }), "storage_error");
          const pending = await second.rpc("instances.get", run);
          assert(pending.controls.threshold === 75 && pending.state.threshold === 75, "the last control reached the runner");
          await expectRpcError(second.rpc("instances.stop", run), "storage_error");
          const rejected = await second.rpc("instances.event", {
            ...run, event: { type: "chat", user: "alice", text: "!hype" },
          }).then(() => null, error => error);
          assert(rejected?.code === "instance_not_running", "the runner has stopped even when its status cannot be saved");
          const previous = { status: "running", current: 60, durable: 60, boot: 60 };
          assertEqual(progress.get(), previous, "the failed Stop leaves all parts of the previous save intact");
          const saved = await second.rpc("instances.get", run);
          assert(saved.status === "stopped" && saved.state.meter === 10,
            "a rejected status write cannot present a phantom live goof");
          await second.rpc("ui.start");
          const home = await waitFor(async () => {
            const view = await second.rpc("ui.snapshot", { waitMs: 80 });
            return view.instances.some(i => i.id === run.instanceId) ? view : null;
          }, { label: "stopped run on Home" });
          assert(home.instances.some(i => i.id === run.instanceId && i.status === "stopped") &&
            !home.elements.some(e => e.key === "return-live"), "the title bar only advertises a real runner");
          await second.rpc("ui.click", { target: "role:button:Library" });
          await second.rpc("ui.click", { target: "key:library-manage-chat-chaos-meter" });
          const menu = await waitFor(async () => {
            const view = await second.rpc("ui.snapshot", { waitMs: 80 });
            return view.elements.some(e => e.key === "library-actions") && view;
          }, { label: "manage the unsaved Stop" });
          assert(menu.elements.some(e => e.name === "Retry saving Stop" && !e.disabled) &&
            !menu.elements.some(e => e.name === "Run"), "Manage offers recovery instead of restarting a stopped goof");
          await second.rpc("ui.click", { target: "role:button:Live controls" });
          await waitFor(async () => {
            const view = await second.rpc("ui.snapshot", { waitMs: 80 });
            return view.texts.some(t => t.includes("Goofs Factory may retry on restart.")) &&
              view.elements.some(e => e.role === "button" && e.name === "Start fresh" && e.disabled);
          }, { label: "Live explains the unsaved status and protects saved progress" });
          const paused = await second.rpc("ui.snapshot", { waitMs: 120 });
          assert(paused.elements.some(e => e.role === "button" && e.name === "Retry saving Stop" && !e.disabled) &&
            !paused.elements.some(e => e.key === "start-goof" && !e.disabled),
            "an unsaved Stop can be retried instead of offering a broken Resume");
          const retry = "Retry saving Stop for " + saved.name;
          await second.rpc("ui.key", { key: "cmd+k" });
          const palette = await second.rpc("ui.setInput", { key: "palette", value: retry });
          assert(palette.paletteLabel === retry, "the palette also offers the recovery action");
          await second.rpc("ui.key", { key: "Escape" });
          await second.rpc("ui.click", { target: "role:button:Retry saving Stop" });
          await waitFor(async () => {
            const view = await second.rpc("ui.snapshot", { waitMs: 80 });
            return view.toast?.title === "Goof stopped, but the status couldn’t be saved" &&
              view.elements.some(e => e.name === "Retry saving Stop" && !e.disabled);
          }, { label: "an unsuccessful retry keeps the last change available" });
          assertEqual(progress.get(), previous, "the retry cannot save just the stopped status");
          await expectRpcError(second.rpc("instances.start", run), "instance_changed");
          db.exec("DROP TRIGGER reject_pause");
          await second.rpc("ui.key", { key: "Escape" });
          await second.rpc("ui.click", { target: "role:button:Retry saving Stop" });
          await waitFor(async () => {
            const view = await second.rpc("ui.snapshot", { waitMs: 80 });
            return view.elements.some(e => e.key === "start-goof" && !e.disabled) &&
              !view.texts.some(t => t.includes("Goofs Factory may retry on restart."));
          }, { label: "Resume becomes available after saving Stop" });
          assertEqual(progress.get(), { status: "stopped", current: 75, durable: 75, boot: 75 },
            "retry saves the last control and stops automatic recovery in one transaction");
          await second.rpc("ui.click", { target: "key:start-goof" });
          await waitFor(async () => {
            const resumed = await second.rpc("instances.get", run);
            return resumed.status === "running" && resumed.state.meter === 10 &&
              resumed.controls.threshold === 75 && resumed.state.threshold === 75;
          }, { label: "Resume keeps progress after retrying Stop", timeout: 15000 });
        } finally {
          db.exec("DROP TRIGGER IF EXISTS reject_pause");
          db.close();
        }
      } finally {
        await second.close({ keepProfile: true });
      }
      const path = join(recoveryProfile, "workspace", "goofs", "chat-chaos-meter", "view.tsx");
      const original = readFileSync(path, "utf8");
      writeFileSync(path, original + "\n");
      const changed = await startDesktop({ profile: recoveryProfile });
      try {
        const run = { instanceId: "recovered" };
        const paused = await changed.rpc("instances.get", run);
        assert(paused.status === "needs_regeneration" && paused.state.meter === 10,
          "a changed build cannot leave a phantom running meter after failed recovery");
        writeFileSync(path, original);
        const resumed = await changed.rpc("instances.start", run);
        assert(resumed.status === "running" && resumed.state.meter === 10 &&
          resumed.controls.threshold === 75 && resumed.state.threshold === 75,
          "restoring the checked build recovers the score and final control after restart");
      } finally {
        await changed.close({ keepProfile: true });
      }
    } finally {
      rmSync(recoveryProfile, { recursive: true, force: true });
    }
  } finally {
    await desktop.close();
    slowHold.resolve("3000");
    await obs.close();
    await twitch.close();
    await slowLlm.close();
    rmSync(obsConfigDir, { recursive: true, force: true });
  }
}

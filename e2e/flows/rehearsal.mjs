import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openOverlayPage } from "../../scripts/debug/overlay.mjs";
import { launchBrowser } from "../lib/browser.mjs";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, assertNoOverflow, waitFor } from "../lib/util.mjs";
import { WsClient } from "../lib/ws.mjs";

export default async function run() {
  const d = await startDesktop();
  const input = (key, value) => d.rpc("ui.setInput", { key: "practice." + key, value });
  const screen = (predicate, label) => waitFor(async () => {
    const s = await d.rpc("ui.snapshot", { waitMs: 150 });
    return predicate(s.rehearsal, s) ? s : null;
  }, { label, timeout: 20000, interval: 100 });
  const control = (s, name, role = "button") =>
    s.elements.find(e => e.role === role && e.name === name && !e.disabled);
  const press = e => d.rpc("ui.click", { target: "path:" + e.path });
  const click = async (name, role) => {
    const s = await screen((_, s) => control(s, name, role), name);
    await press(control(s, name, role));
  };
  const confirm = async name => {
    const prompt = await screen((_, s) => s.confirm?.label === name, "confirm " + name);
    const dialog = prompt.elements.find(e => e.role === "alertdialog");
    await press(prompt.elements.find(e => e.role === "button" && e.name === name && e.path.startsWith(dialog.path + "/")));
  };
  const meterStop = async () => {
    await click("Running goofs");
    const runs = await screen((_, s) => control(s, "Live meter") && control(s, "Live stop"), "both live goofs listed");
    const meter = control(runs, "Live meter");
    const stop = runs.elements.find(e => e.parent === meter.parent && e.role === "button" && e.name === "Stop live goof");
    assert(stop && !stop.disabled, "Stop stays reachable for the meter alongside other running goofs");
    return stop;
  };
  const open = async name => {
    const running = !name.startsWith("Open ");
    if (running) await click("Running goofs");
    await click(name);
    const studio = await screen((r, s) => running ? s.texts.includes("Live controls") : r && s.texts.includes("Private preview"),
      name + " opens in the right mode");
    await click("Configure");
    await screen((_, s) => s.texts.includes("This goof has no configurable settings."), "settings inspected");
    await click("Cancel");
    if (running) {
      await screen((_, s) => s.texts.includes("Live controls"), "Cancel restores Live");
      await click("Rehearse");
    }
    const started = await screen((r, s) => r?.messages === 0 && s.texts.includes("Simulated chat"), "private runner ready");
    return { studio, started };
  };
  const activity = (s, key = "chat:" + s.rehearsal.id) => {
    const feed = s.elements.find(e => e.key === key);
    assert(feed, "activity feed is present: " + key);
    const rows = s.elements.filter(e => e.parent === feed.index).map(row =>
      s.elements.filter(e => e.path.startsWith(row.path + "/") && e.text).map(e => e.text)
    ).filter(row => row.length);
    const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    for (const row of rows) assertEqual(row.filter(t => time.test(t)).length, 1, "one clock time per activity");
    return rows.map(row => row.filter(t => !time.test(t) && t !== "Replay" && t !== "Replay privately"));
  };
  try {
    cpSync(join(repoRoot, "e2e", "fixtures", "obs-stream-stop"),
      join(d.profile, "workspace", "goofs", "obs-stream-stop"), { recursive: true });
    cpSync(join(repoRoot, "e2e", "fixtures", "chat-identity"),
      join(d.profile, "workspace", "goofs", "chat-identity"), { recursive: true });
    await d.rpc("ui.start");
    await d.rpc("ui.resize", { width: 900, height: 700 });
    await click("Library");
    await screen((_, s) => s.elements.some(e => e.name === "Open Chat Chaos Meter"), "library loaded");
    const { started: identity } = await open("Open Chat Identity");
    const key = JSON.parse(readFileSync(join(d.profile, "service.json"))).install_capability;
    const privateState = async () => {
      const response = await fetch(d.ready.url + "/obs/" + identity.rehearsal.id + "?key=" + key);
      const html = await response.text();
      return JSON.parse(html.match(/id="goofs-overlay-config">([^<]+)<\/script>/)[1]).initialState;
    };
    let messages = 0;
    for (const [user, role, tier] of [
      ["Ada", "moderator", 2], ["Kai", "vip", 0], ["Mo", "viewer", 1],
      ["Rae", "viewer", 3], ["Nico", "broadcaster", 0], ["Sam", "viewer", 0], ["ADA", "moderator", 2],
    ]) {
      await click("Viewer details");
      await screen((_, s) => s.elements.some(e => e.key === "practice.user"), "viewer editor");
      if (user === "Ada") await click("Ada");
      else await input("user", user);
      await click("Done");
      await input("message", "hello");
      await click("Send test message");
      messages++;
      const sent = await screen(r => r?.messages === messages, "simulate " + user);
      if (user === "Ada") {
        assertEqual(activity(sent).at(-1).slice(0, 4), ["Ada", "hello", "Moderator", "Tier 2"], "preset viewer badges");
      }
      const current = await privateState();
      assertEqual(current.lastRole, role, "role for " + user);
      assertEqual(current.lastTier, tier, "tier for " + user);
      assertEqual(current.lastSubscriber, tier > 0 || user === "Kai", "unknown tier remains subscribed");
      assertEqual(current.lastAuthorId, "sim:" + user.toLowerCase(), "stable viewer identity");
    }
    assertEqual((await privateState()).returning, 1, "case changes retain the same simulated viewer");
    await click("Rehearsal options");
    await click("End rehearsal");
    await screen(r => !r, "end identity rehearsal");
    await click("Library");
    const { started: fresh } = await open("Open Chat Chaos Meter");
    const resetWarning = "Starting a situation resets rehearsal progress.";
    const [first, second] = fresh.rehearsal.takes;
    assert(fresh.texts.includes("Private preview") && fresh.texts.includes("Simulated chat") &&
      control(fresh, "Send example") && fresh.texts.some(t => t.includes("!chaos +1")), "private chat teaches the available example");
    assert(control(fresh, "Try a situation") && control(fresh, "Rehearsal options") &&
      ![first, "Step through", "Play", resetWarning].some(t => fresh.texts.includes(t)), "situations start collapsed");
    assert(fresh.rehearsal.muted && control(fresh, "Turn on preview sound"), "a new private preview starts muted");
    await d.rpc("settings.set", { key: "ui.language", value: "ru" });
    const ru = await screen((r, s) => r?.id === fresh.rehearsal.id && control(s, "Событие") &&
      control(s, "Отправить пример"), "compact Russian rehearsal");
    const stage = ru.elements.find(e => e.key === "audience");
    const change = ru.elements.find(e => e.key === "practice.placement");
    const event = ru.elements.find(e => e.key === "practice.add-event");
    const summary = ru.elements.find(e => e.parent === change?.index && e.text);
    assert(stage && change && event && summary, "Russian placement and chat controls are present");
    const right = e => e.rect[0] + e.rect[2];
    assert(change.rect[0] >= stage.rect[0] - 0.5 && right(summary) <= right(stage) + 0.5 &&
      right(change) <= right(stage) + 0.5 && right(change) <= event.rect[0],
      "Russian placement summary and control stay inside the preview column, clear of the event button");
    assertNoOverflow(ru, "compact Russian rehearsal");
    await d.rpc("settings.set", { key: "ui.language", value: "en" });
    await screen((r,s) => r?.id === fresh.rehearsal.id && s.texts.includes("Send example"), "restore English rehearsal");
    await click("Send example");
    const example = await screen((r, s) => r?.messages === 1 && s.texts.some(t => t.includes("meter: 1")) &&
      !s.texts.includes("Send an example to try it out."), "the first private result appears in chat");
    assertEqual(activity(example).at(-1), ["Alex", "!chaos", "meter: 1 · total: 1"], "first private result belongs to Alex");
    await click("Try a situation");
    const situations = await screen((r,s) => r?.messages === 1 && [first, second, "Step through", "Play", resetWarning]
      .every(t => s.texts.includes(t)), "opening situations explains the reset and preserves the example");
    assertNoOverflow(situations, "compact situations");
    await click("Close");
    await screen((r,s) => r?.messages === 1 && !s.texts.includes(first) && !s.texts.includes(resetWarning),
      "closing situations preserves private progress");
    await click("Live");
    await screen((r, s) => r?.messages === 1 && s.texts.includes("Before you start") &&
      control(s, "Start with manual controls") && s.texts.includes("Starting this goof ends rehearsal. It doesn’t start an OBS broadcast.") &&
      !s.texts.includes("Send example") && !s.elements.some(e => e.key === "practice.message"),
      "Live hides private inputs and waits for an explicit Start");
    assertEqual((await d.rpc("instances.list")).instances.length, 0, "Live navigation never starts an instance");
    await click("Rehearse");
    await screen((r,s) => r?.messages === 1 && s.texts.includes("Send example"), "practice survives navigation");
    await click("Rehearsal options");
    await click("End rehearsal");
    await screen(r => !r, "return to Studio");
    assertEqual((await d.rpc("instances.list")).instances.length, 0, "rehearsing before Start leaves no live instance");
    await d.rpc("goofs.edit", { goofId: "chat-chaos-meter" });
    const panel = await d.rpc("panel.compile", { goofId: "chat-chaos-meter" });
    assertEqual(panel.status, "active", "the meter panel is approved");
    for (const [goofId, id, name] of [
      ["chat-chaos-meter", "live-meter", "Live meter"],
      ["obs-stream-stop", "live-stop", "Live stop"],
    ]) {
      await d.rpc("instances.create", { goofId, id, name });
      await d.rpc("instances.start", { instanceId: id });
    }
    const { started } = await open("Live meter");
    const privatePanel = await screen((r,s) => r && s.texts.includes("Threshold up") &&
      !s.texts.includes("Practice controls"), "rehearsal renders the approved panel");
    assertNoOverflow(privatePanel, "shared rehearsal panel");
    assert(started.texts.some(t => t.includes("!chaos +1")), "show an actionable public chat example");
    assertNoOverflow(started, "compact rehearsal");
    await meterStop();
    await click("Close");
    assert(!started.elements.some(e => ["Open overlay in browser", "Copy URL", "Add to OBS"].includes(e.name)), "live controls are separate");
    const id = started.rehearsal.id;
    const url = d.ready.url + "/obs/" + id;
    const get = target => fetch(target, { signal: AbortSignal.timeout(5000) });
    assertEqual((await get(url)).status, 403, "private preview requires a capability");
    const installKey = JSON.parse(readFileSync(join(d.profile, "service.json"))).install_capability;
    const readPreview = async credential => {
      const response = await get(url + "?key=" + credential);
      assertEqual(response.status, 200, "a valid capability opens the private preview");
      const html = await response.text();
      return JSON.parse(html.match(/id="goofs-overlay-config">([^<]+)<\/script>/)[1]);
    };
    const boot = await readPreview(installKey);
    const sessionKey = new URL(boot.wsUrl).searchParams.get("key");
    assert(sessionKey && sessionKey !== installKey, "private preview boot config carries a session-scoped key");
    const preview = () => readPreview(sessionKey);
    assertEqual(boot.initialState.meter, 0, "fresh preview");
    assertEqual((await preview()).initialState.meter, 0, "session key opens fresh preview");
    await click("Send example");
    await screen(r => r?.messages === 1, "one-click example");
    assertEqual((await preview()).initialState.meter, 1, "example runs the real logic");
    await d.rpc("ui.resize", { width: 1280, height: 800 });
    await click("Viewer details");
    await screen((_, s) => s.elements.some(e => e.key === "practice.user"), "edit the viewer name");
    await input("user", "Pip");
    await click("Moderator");
    await click("Done");
    await screen((_, s) => s.texts.includes("Role: Moderator"), "independent moderator role");
    await input("message", "hello");
    await click("Send test message");
    const mod = await screen(r => r?.messages === 2, "moderator sends without subscribing");
    assertEqual(activity(mod).at(-1), ["Pip", "hello", "Moderator"], "no subscriber badge before choosing a tier");
    await click("Viewer details");
    const profile = await screen((_, s) => control(s, "Tier 3") && control(s, "Moderator"), "role and subscription picker");
    assertNoOverflow(profile, "wide viewer picker");
    await click("Tier 3");
    await click("Done");
    await screen((_, s) => s.texts.includes("Subscription: Tier 3"), "moderator can also subscribe");
    await input("message", "!chaos +1");
    await click("Send test message");
    const chat = await screen((r, s) => r?.messages === 3 && s.texts.includes("Tier 3") && s.texts.includes("Moderator"),
      "named viewer and chat badges");
    assertEqual(activity(chat).slice(-5), [
      ["Alex", "!chaos", "meter: 1 · total: 1"],
      ["Pip", "Role: Moderator"],
      ["Pip", "hello", "Moderator"],
      ["Pip", "Subscription: Tier 3"],
      ["Pip", "!chaos", "Moderator", "Tier 3", "meter: 2 · total: 2"],
    ], "viewer edits and commands keep their own badges and outcomes in time order");
    assertNoOverflow(chat, "wide transcript");
    await click("Live");
    await screen((r, s) => r?.id === id && control(s, "Live options"), "operate live without replacing the private copy");
    await click("Live options");
    await screen((_, s) => control(s, "Open overlay in browser"), "overlay is available in Live options");
    await click("Set up OBS manually");
    await screen((_, s) => control(s, "Copy URL"), "manual overlay setup");
    await click("Close");
    await click("Threshold up");
    const saved = () => d.rpc("instances.get", { instanceId: "live-meter" });
    await screen((_, s) => s.texts.includes("65") && s.texts.includes("threshold: 65"), "live threshold updates the displayed binding");
    assertEqual((await saved()).state.threshold, 65, "live action reaches the running copy");
    assertEqual((await preview()).initialState.threshold, 60, "live action leaves rehearsal alone");
    const audience = (user, text) => d.rpc("instances.event", { instanceId: "live-meter", event: { type: "chat", user, text } });
    await audience("Kit", "hello from live");
    await audience("Pip", "!chaos +1");
    const filtered = await screen((_, s) => control(s, "Replay privately: Pip · !chaos"), "live viewer command");
    const liveRows = [
      ["Goofs Factory", "Goof started"],
      ["You", "Raise the threshold", "threshold: 65"],
      ["Pip", "!chaos", "meter: 1 · total: 1"],
    ];
    assertEqual(activity(filtered, "studio.feed:live-meter:false"), liveRows, "Events only pairs inputs with real results");
    assert(!filtered.texts.some(t => t.includes("hello from live")), "raw chat stays out of Events only");
    await d.rpc("ui.key", { key: "Escape" });
    await d.rpc("settings.set", { key: "ui.language", value: "ru" });
    const translated = await screen((_, s) => control(s, "Повысить порог") && s.texts.includes("порог: 65"),
      "the panel and the live transcript change to Russian");
    assert(translated.elements.some(e => e.role === "button" && e.name.startsWith("Повторить") && e.name.endsWith("Вы · Повысить порог")) &&
      !translated.texts.includes("Raise the threshold"), "the manual action and its replay use the checked control's localized label");
    await d.rpc("settings.set", { key: "ui.language", value: "en" });
    await click("Event details");
    const details = await screen((_, s) => s.texts.includes("Last input: Chat message") && s.texts.includes("Commands received"),
      "Event details includes the last input and command count");
    const dialog = details.elements.find(e => e.role === "dialog" && e.name === "Event details");
    const detailText = details.elements.filter(e => e.path.startsWith(dialog.path + "/")).map(e => e.text);
    assert(detailText.includes("threshold: 65") && detailText.includes("meter: 1 · total: 1") &&
      !detailText.includes("hello from live"), "details preserve outcomes and respect the chat filter");
    await click("Close");
    await click("All");
    const all = await screen((_, s) => s.texts.includes("hello from live"), "All opts into raw chat");
    assertEqual(activity(all, "studio.feed:live-meter:true"), [...liveRows.slice(0, 2), ["Kit", "hello from live"], liveRows[2]],
      "raw chat slots between the manual action and the command");
    for (let i = 0; i < 48; i++) await audience("Sam", "message " + i);
    const busy = await screen((_, s) => s.texts.includes("message 47"), "All follows a busy chat");
    const history = activity(busy, "studio.feed:live-meter:true");
    assert(history.length === 40 && history.at(-1)[1] === "message 47" && !busy.texts.includes("message 0"),
      "All keeps the newest messages within the activity limit");
    await click("Events only");
    const afterBurst = await screen((_, s) => !s.texts.includes("message 47") && control(s, "All"), "raw chat hidden again");
    assertEqual(activity(afterBurst, "studio.feed:live-meter:false"), liveRows, "busy chat keeps the latest actions and results");
    await click("Configure");
    const noSettings = await screen((r, s) => r?.id === id && s.texts.includes("This goof has no configurable settings."),
      "Configure keeps the rehearsal");
    assert(!noSettings.texts.some(t => t.includes("Saving resets rehearsal")), "no save warning without editable settings");
    await meterStop();
    await click("Close");
    await click("Cancel");
    await screen((_, s) => s.texts.includes("Live controls") && control(s, "Live options"), "Cancel returns to Live");
    await click("Rehearse");
    await screen((r, s) => r?.id === id && r.messages === 3 && s.texts.includes("Send example"), "return to the private copy");
    const state = (await preview()).initialState;
    assert(state.meter === 2 && state.history.some(h => h.author === "Pip"), "named chat reaches only rehearsal");
    await click("Threshold down");
    await screen((r, s) => r?.feedback === "Lower the threshold" && s.texts.includes("55"),
      "private binding tracks only private state");
    assertEqual((await preview()).initialState.threshold, 55, "rehearsal action changes private threshold");
    assertEqual((await saved()).state.threshold, 65, "private action leaves the live threshold alone");
    await click("Reset");
    const cleared = await screen(r => r?.changes.includes("meter: 0"), "practice control");
    assertEqual((await preview()).initialState.meter, 0, "practice control changes preview");
    assertEqual((await saved()).state.meter, 1, "private Reset leaves live progress intact");
    await click("Live");
    await click("Replay privately: You · Raise the threshold");
    const replay = await screen((r, s) => r?.id === id && r.feedback === "Private replay · You · Raise the threshold" &&
      s.texts.includes("threshold: 60"), "manual replay applies to the existing private copy");
    assertEqual(activity(replay).slice(-3), [
      ["You", "Lower the threshold", "threshold: 55"],
      ["You", "Reset the meter", "meter: 0 · total: 0"],
      ["You", "Replay · Raise the threshold", "threshold: 60"],
    ], "replay recomputes the private result instead of copying the live receipt");
    assertEqual(replay.rehearsal.clock, cleared.rehearsal.clock, "a manual replay consumes no private time");
    assertEqual(replay.rehearsal.messages, 3, "a manual replay adds no chat");
    assertEqual((await preview()).initialState.threshold, 60, "replay changes the private overlay");
    assertEqual((await saved()).state.threshold, 65, "replay leaves the live threshold alone");
    await click("Turn on preview sound");
    await screen((r, s) => r?.muted === false && control(s, "Mute preview sound"), "preview sound enabled");
    await click("Try a situation");
    await click("Step through");
    const step = await screen((r, s) => r?.take === 0 && r.next && r.messages === 1 && s.texts.includes(r.feedback) &&
      control(s, "Next step") && control(s, "Resume playback") && !s.texts.includes(resetWarning),
      "stepping collapses the choices and keeps progress and transport visible");
    assert(!step.rehearsal.muted, "starting a situation keeps the sound setting");
    await click("Try a situation");
    await click(second, "radio");
    await screen((r, s) => r?.take === 0 && r.messages === 1 && control(s, "Play") && s.texts.includes(resetWarning),
      "choosing a different situation keeps the active take");
    await click("Close");
    await screen((r, s) => r?.take === 0 && control(s, "Resume playback") && control(s, "Next step"),
      "closing the chooser restores transport");
    await click("Next step");
    const next = await screen((r, s) => r?.take === 0 && r.messages === 2 && s.texts.includes(first) && s.texts.includes(r.feedback),
      "the active situation advances while the chooser is closed");
    assert(activity(next).at(-1).some(t => t.includes("meter: 11") && t.includes(next.rehearsal.feedback)),
      "the second step shows both its result and progress");
    await click("Resume playback");
    // The last two steps may finish between snapshots.
    await screen((r, s) => r?.messages === 3 && !r.playing && r.feedback.endsWith("Complete") && s.texts.includes(r.feedback),
      "resumed scenario completes");
    await click("Try a situation");
    await click("Play");
    await screen((r, s) => r?.take === 1 && r.feedback.endsWith("Complete") && s.texts.includes(second),
      "Play runs the selected situation");
    assertEqual((await preview()).initialState.alerts, 2, "second situation crosses the threshold twice");
    await click("Try a situation");
    await click(first, "radio");
    await click("Step through");
    const partial = await screen(r => r?.take === 0 && r.next && r.messages === 1, "unfinished situation");
    await click("Close situation");
    const closed = await screen((r, s) => r?.take === null && !r.next && !r.playing && r.messages === 1 &&
      !control(s, "Next step") && !control(s, "Resume playback") && !control(s, "Close situation"),
      "dismissing a situation clears the transport and retains progress");
    assertEqual(activity(closed), activity(partial), "closing preserves the transcript");
    assertEqual((await preview()).initialState.meter, 1, "closing preserves the overlay");
    await click("Rehearsal options");
    await click("Reset rehearsal");
    await screen((r, s) => s.confirm?.label === "Reset rehearsal" && r?.messages === 1, "reset waits for confirmation");
    await confirm("Reset rehearsal");
    const reset = await screen((r, s) => r?.messages === 0 && !s.confirm && s.texts.includes("Rehearsal reset"), "private state reset");
    assert(!reset.rehearsal.muted && control(reset, "Mute preview sound"), "reset keeps the preview sound setting");
    assertEqual((await preview()).initialState.meter, 0, "confirmed reset clears the overlay");
    await click("Mute preview sound");
    await screen((r, s) => r?.muted && control(s, "Turn on preview sound"), "preview sound muted again");
    await click("Event");
    const picker = await screen((_,s) => s.texts.includes("Stream offline"), "Twitch event picker");
    for (const name of ["Subscription", "Raid", "Cheer", "Channel Points", "Stream online", "Follow", "Gift subscription", "Poll", "Prediction"]) {
      assert(picker.elements.some(e => e.role === "button" && e.name === name), "can rehearse " + name);
    }
    await click("Cheer");
    await click("Send event");
    await screen((r, s) => r?.messages === 0 && r.feedback.startsWith("Cheer (500)") && s.texts.includes("Cheered 500 bits") &&
      s.texts.includes(r.changes),
      "a simulated cheer uses the default amount and stays out of the chat count");
    await click("Auto chat", "switch");
    await screen(r => r?.messages > 0, "background chat");
    await click("Speed: 1×");
    await screen(r => r?.chatterRate === 2, "chatter rate changes");
    await click("Auto chat", "switch");
    await screen(r => r?.chatter === false, "background chat stopped");
    await click("Turn on preview sound");
    await click("Auto chat", "switch");
    const auto = await screen(r => r?.chatter && !r.muted, "automatic practice with sound");
    await click("Live");
    const paused = await screen((r, s) => s.workspace === "Live" && r?.id === auto.rehearsal.id && !r.chatter && !r.playing,
      "leaving Rehearse stops simulated playback");
    await click("Rehearse");
    const returned = await screen((r, s) => s.workspace === "Rehearse" && r?.id === paused.rehearsal.id && control(s, "Mute preview sound"),
      "returning keeps the private session and sound preference");
    assert(!returned.rehearsal.chatter && returned.rehearsal.messages === paused.rehearsal.messages,
      "the background did not manufacture extra messages");
    await click("Mute preview sound");
    let socket;
    try {
      try {
        socket = await WsClient.connect(boot.wsUrl, 5000);
      } catch {
        assert(false, "private session key opens the preview socket");
      }
      socket.send({ type: "ping" });
      const pong = await socket.next(m => m?.type === "pong", 5000, "private preview socket pong")
        .catch(() => { throw new Error("private preview socket did not reply"); });
      assertEqual(pong.type, "pong", "private preview socket is live before End");
      await click("Rehearsal options");
      await click("End rehearsal");
      await screen(r => !r, "preview closed");
      const closed = await socket.waitClosed(5000);
      assert(closed.code === 1000 && closed.reason === "Rehearsal ended",
        "the existing private preview socket recognizes a terminal End");
      assertEqual((await get(url + "?key=" + sessionKey)).status, 404, "ending rejects the old private session key");
    } finally {
      socket?.close();
    }
    assertEqual((await saved()).state.meter, 1, "live meter unchanged");
    const automation = await open("Live stop");
    assert(!automation.studio.texts.includes("OBS overlay") && !control(automation.studio, "Place overlay"),
      "nonvisual goof skips placement");
    assert(automation.started.texts.includes("Simulated chat") && automation.started.texts.some(t => t.includes("no visual overlay")) &&
      !automation.started.elements.some(e => e.key === "audience"), "nonvisual rehearsal uses activity instead of an empty browser");
    assert(automation.started.texts.includes("Private preview") && control(automation.started, "Event") &&
      automation.started.elements.some(e => e.key === "practice.message") && !automation.started.texts.includes("Send example") &&
      !automation.started.texts.some(t => t.includes("obs-stop-secret")), "manual testing stays available without exposing an example");
    await click("Rehearsal options");
    const options = await screen((_, s) => control(s, "Rehearsal details"), "nonvisual rehearsal options");
    assert(!options.elements.some(e => e.name === "Open private preview"), "no browser action without an overlay");
    await click("Rehearsal details");
    await screen((_, s) => s.texts.some(t => t.includes("0 messages")), "rehearsal details show private progress");
    await click("Close");
    await input("message", "obs-stop-secret");
    await click("Send test message");
    await screen((r, s) => r?.changes.includes("Would stop the OBS stream") &&
      s.texts.some(t => t.includes("Would stop the OBS stream")), "stream stop is simulated and the receipt is visible");
    assertEqual((await d.rpc("instances.get", { instanceId: "live-stop" })).state.chats, 0, "live automation received no rehearsal chat");
    assertEqual((await d.rpc("instances.list")).instances.length, 2, "practice never creates a durable instance");
    await click("Rehearsal options");
    await click("End rehearsal");
    await screen(r => !r, "stop automation practice");
    assertEqual((await saved()).state.meter, 1, "live progress before Stop");
    const finalPractice = await open("Live meter");
    await press(await meterStop());
    const stopped = await screen((r, s) => r?.id === finalPractice.started.rehearsal.id &&
      s.instances.some(i => i.id === "live-meter" && i.status !== "running") &&
      s.instances.some(i => i.id === "live-stop" && i.status === "running"), "Stop leaves the private runner and other goof available");
    if (stopped.elements.some(e => e.key === "status-popover")) await click("Close");
    await click("Live");
    await screen((r, s) => r && s.texts.includes("Resume Live meter?") && s.texts.includes("Resume keeps your saved progress and settings."),
      "stopped instance can resume");
    await click("Resume with manual controls");
    await screen((r, s) => !r && s.texts.includes("Live controls") && control(s, "Stop live goof"), "Resume ends practice");
    assertEqual((await saved()).state.meter, 1, "Resume keeps previously saved live progress");
    await screen((_,s) => !s.pending.includes("stop:live-meter"), "Stop unlocked");
    await click("Stop live goof");
    await screen((_,s) => s.texts.includes("Start fresh") && !s.pending.includes("start:chat-chaos-meter"), "fresh start available");
    await click("Start fresh");
    await click("Cancel");
    assertEqual((await saved()).state.meter, 1, "cancel keeps progress");
    await click("Start fresh");
    await confirm("Start fresh");
    await screen((_, s) => s.texts.includes("Live controls") && control(s, "Stop live goof"), "start with initial state");
    assertEqual((await saved()).state.meter, 0, "fresh start uses approved initial state");
    assertEqual((await d.rpc("instances.list")).instances.length, 2, "starting fresh keeps the same instance");
    await checkRps(d, installKey, { click, screen, confirm, input });
  } finally {
    await d.close();
  }
}

async function privateRpsUpdates(d, goofId) {
  // Live has already loaded the curated goof. Only the rehearsal copy sends two X-only updates.
  await d.rpc("goofs.edit", { goofId });
  const path = join(d.profile, "workspace", "goofs", goofId, "scene.ts");
  const source = readFileSync(path, "utf8");
  const viewFile = join(d.profile, "workspace", "goofs", goofId, "view.tsx");
  writeFileSync(viewFile, readFileSync(viewFile, "utf8")
    .replace("  SceneCanvas,", "  SceneCanvas, useScene,")
    .replace("  const winner =", `  const count = useScene("${goofId}").summary?.requestedCount;
  const winner =`)
    .replace("RPS Battle Royale", "Units in view: {count ?? -1}"));
  const anchor = "if (entities.length === 0) {";
  assert(source.includes(anchor), "RPS has a batch encoder to instrument");
  writeFileSync(path, source.replace(anchor, `
    if ((seq === 3 || seq === 4) && entities.length === 2) {
      const payload = GFSB_OP_HEADER_BYTES + 8;
      const buffer = new ArrayBuffer(GFSB_HEADER_BYTES + payload);
      const view = new DataView(buffer);
      const bytes = new Uint8Array(buffer);
      writeHeader(view, bytes, sceneId, generation, seq, tick, 0, 1, payload);
      view.setUint8(53, COLUMN_X);
      view.setUint8(GFSB_HEADER_BYTES, 2);
      view.setUint16(GFSB_HEADER_BYTES + 2, 1, true);
      view.setUint32(GFSB_HEADER_BYTES + GFSB_OP_HEADER_BYTES, entities[seq - 3]!.id, true);
      view.setFloat32(GFSB_HEADER_BYTES + GFSB_OP_HEADER_BYTES + 4, seq === 3 ? 800 : 1100, true);
      return bytes;
    }
    ${anchor}`));
}

async function checkRps(d, installKey, { click, screen, confirm, input }) {
  const goofId = "rps-battle-royale";
  const instanceId = "live-rps";
  const { capability } = await d.rpc("instances.create", { goofId, id: instanceId, name: "Live RPS" });
  await d.rpc("instances.start", { instanceId });
  await d.rpc("instances.event", { instanceId, event: { type: "chat", user: "Live", text: "!join scissors 35 40" } });
  const saved = (await d.rpc("instances.get", { instanceId })).state;
  await click("Running goofs");
  await click("Live RPS");
  await screen((_, s) => s.texts.includes("Live controls"), "RPS is live");
  await privateRpsUpdates(d, goofId);
  await click("Rehearse");
  const { rehearsal } = await screen(r => r?.goofId === goofId && r.muted, "RPS rehearsal starts muted");
  const url = d.ready.url + "/obs/" + rehearsal.id;
  assertEqual((await fetch(url + "?key=" + capability)).status, 403, "the live key cannot open private RPS");
  const browser = await launchBrowser();
  try {
    const open = async (target, key) => {
      const overlay = await openOverlayPage(browser, target + "?key=" + key, { secrets: [key] });
      assert(overlay.ready && !overlay.overlayError, "RPS overlay mounted");
      return overlay.page;
    };
    const scene = (page, seq, count) => waitFor(async () => {
      const s = await page.evaluate(id => window.__GOOFS_OVERLAY__?.getSummary(id), goofId);
      return s?.seq === seq && s.drawnCount === count && (!seq || s.generation === 1) ? s : null;
    }, { label: "RPS sequence " + seq + " with " + count + " visible units" });
    const live = await open(d.ready.url + "/obs/" + instanceId, capability);
    const before = await scene(live, 1, 1);
    const page = await open(url, installKey);
    const sessionKey = await page.evaluate(() => {
      const boot = JSON.parse(document.getElementById("goofs-overlay-config").textContent);
      return new URL(boot.wsUrl).searchParams.get("key");
    });
    assert(sessionKey && sessionKey !== installKey && sessionKey !== capability, "RPS uses its private socket key");
    const delayed = await browser.newPage();
    const health = readFileSync(join(repoRoot, "apps/desktop/src/rune_ui/preview/health.js"), "utf8");
    const initial = Promise.withResolvers(), reconnect = Promise.withResolvers();
    let connections = 0;
    await delayed.clock.install();
    await delayed.routeWebSocket("**/ws/obs/**", ws => {
      const server = ws.connectToServer();
      const gate = ++connections === 1 ? initial : reconnect;
      server.onMessage(async data => { await gate.promise; ws.send(data); });
    });
    await delayed.goto(url + "?key=" + sessionKey).catch(() => { throw new Error("could not load the delayed private overlay"); });
    await delayed.waitForFunction(() => window.__GOOFS_OVERLAY__?.phase === "ready");
    assertEqual(await delayed.evaluate(health), 0, "an iframe handshake alone cannot certify the private preview");
    initial.resolve();
    await waitFor(async () => await delayed.evaluate(health) === 1,
      { label: "the first private state enables the renderer", timeout: 5000 });
    await scene(page, 0, 0);
    const viewport = page.viewportSize();
    const center = ({ width, height } = viewport) => page.screenshot({
      omitBackground: true,
      clip: { x: width / 2 - 16, y: height / 2 - 16, width: 32, height: 32 },
    });
    const empty = await center();
    const sendJoin = async text => {
      await input("message", text);
      await click("Send test message");
    };
    const viewCount = count => waitFor(() => page.frameLocator("#goofs-view-frame")
      .getByText(new RegExp("Units in view: " + count + "$", "i")).isVisible(),
      { label: "useScene reports " + count + " units", timeout: 5000 });
    await sendJoin("!join rock 50 50");
    await scene(page, 1, 1);
    await viewCount(1);
    await waitFor(async () => !empty.equals(await center()), { label: "rock paints the transparent center of the arena" });
    try {
      // The 16:9 arena fits at the top left. Stretching the old canvas would put the rock at (400, 300).
      await page.setViewportSize({ width: 800, height: 600 });
      await waitFor(async () => !empty.equals(await center({ width: 800, height: 450 })) && empty.equals(await center()),
        { label: "the same rock moves to the resized arena center and leaves its old pixels clear", timeout: 5000 });
    } finally {
      await page.setViewportSize(viewport);
    }
    await waitFor(async () => !empty.equals(await center()), { label: "the rock returns to center when the viewport is restored" });
    await sendJoin("!join paper 60 50");
    const joined = await scene(page, 2, 2);
    let aliveAtClose;
    page.on("websocket", socket => {
      let alive;
      socket.on("framereceived", ({ payload }) => {
        if (typeof payload !== "string") return;
        const message = JSON.parse(payload);
        if (message.type === "state") alive = message.state.alive;
      });
      socket.on("close", () => { aliveAtClose = alive; });
    });
    await page.reload();
    assertEqual((await scene(page, 2, 2)).entityHash, joined.entityHash, "reload replays both private units");
    await viewCount(2);
    await scene(delayed, 2, 2);
    await click("Rehearsal options");
    await click("Reset rehearsal");
    await confirm("Reset rehearsal");
    await screen(r => r?.id === rehearsal.id && r.messages === 0, "RPS resets in place");
    await scene(page, 0, 0);
    await waitFor(async () => empty.equals(await center()), { label: "reset clears the arena pixels" });
    assertEqual(aliveAtClose, 0, "the last scoreboard before reconnect already shows the reset");
    await viewCount(0);
    await waitFor(() => connections > 1, { label: "the reset socket reconnects" });
    assertEqual(await delayed.evaluate(health), 1, "a normal reset gets a chance to reconnect");
    await delayed.clock.fastForward(10_000);
    assertEqual(await delayed.evaluate(health), -1, "a reset cannot wait forever for its next state");
    reconnect.resolve();
    await waitFor(async () => await delayed.evaluate(health) === 1,
      { label: "the host snapshot restores a delayed connection", timeout: 5000 });
    await delayed.close();
    await sendJoin("!join rock 50 50");
    await scene(page, 1, 1);
    await waitFor(async () => !empty.equals(await center()), { label: "the first new unit reuses the mounted arena" });
    await sendJoin("!join paper 60 50");
    await scene(page, 2, 2);
    await click("Try a situation");
    await click(rehearsal.takes[0], "radio");
    await click("Step through");
    await scene(page, 1, 1);
    for (const [seq, count] of [[2, 2], [3, 2], [4, 2], [5, 1], [6, 0]]) {
      await click("Next step");
      const rendered = await scene(page, seq, count);
      if (seq === 3 || seq === 4) {
        assertEqual(rendered.bounds.minX, 800, "the first private update moves only the rock");
        if (seq === 4) assertEqual(rendered.bounds.maxX, 1100, "the second private update moves the paper");
        await page.reload();
        assertEqual((await scene(page, seq, 2)).entityHash, rendered.entityHash, "reload preserves both sprites after update " + seq);
      }
    }
    await page.reload();
    await scene(page, 6, 0);
    await click("Next step");
    await scene(page, 7, 1);
    // Keep a second private page between connections until after End has revoked its key.
    const paused = await open(url, sessionKey);
    await scene(paused, 7, 1);
    await paused.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await paused.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
    await click("Rehearsal options");
    await click("Reset rehearsal");
    await confirm("Reset rehearsal");
    await scene(page, 0, 0);
    await waitFor(() => paused.evaluate(() => window.__GOOFS_OVERLAY__.getSummaries()[0]?.requestedCount === 0),
      { label: "second page saw the reset without reconnecting" });
    await sendJoin("!join rock 50 50");
    await scene(page, 1, 1);
    assertEqual(await paused.evaluate(() => window.__GOOFS_OVERLAY__.getSummaries()[0]?.requestedCount), 0,
      "the second page missed the new connection");
    await page.evaluate(() => {
      const canvas = document.getElementById("goofs-scene-canvas");
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      canvas.dispatchEvent(new Event("webglcontextrestored"));
    });
    await page.waitForFunction(id => window.__GOOFS_OVERLAY__.getSummary(id)?.recoveries > 0, goofId);
    await click("Rehearsal options");
    await click("End rehearsal");
    await screen(r => !r, "RPS rehearsal ended");
    await page.waitForFunction(() => {
      const api = window.__GOOFS_OVERLAY__;
      return api.phase === "disposed" && !api.isReady() && !api.getSummaries().length &&
        !document.querySelector("#goofs-view-frame, #goofs-scene-canvas");
    }, null, { timeout: 5000 });
    await paused.clock.resume();
    await waitFor(() => paused.evaluate(() => window.__GOOFS_OVERLAY__.phase === "disposed" && !document.querySelector("iframe,canvas")),
      { label: "End retires a private overlay that missed the terminal frame", timeout: 5000 });
    await paused.close();
    assertEqual((await fetch(url + "?key=" + sessionKey)).status, 404, "End revokes the private RPS key");
    assertEqual((await d.rpc("instances.get", { instanceId })).state, saved, "live RPS state is untouched");
    assertEqual((await scene(live, 1, 1)).entityHash, before.entityHash, "the live arena is untouched");
    await live.reload();
    assertEqual((await scene(live, 1, 1)).entityHash, before.entityHash, "the live replay survived private End");
  } finally {
    await browser.close();
  }
}

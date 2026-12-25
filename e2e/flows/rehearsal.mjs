import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, assertNoOverflow, waitFor } from "../lib/util.mjs";
import { WsClient } from "../lib/ws.mjs";

export default async function run() {
  const d = await startDesktop();
  const click = name => d.rpc("ui.click", { target: "role:button:" + name });
  const input = (key, value) => d.rpc("ui.setInput", { key: "practice." + key, value });
  const screen = (predicate, label) => waitFor(async () => {
    const s = await d.rpc("ui.snapshot", { waitMs: 150 });
    return predicate(s.rehearsal, s) ? s : null;
  }, { label, timeout: 20000, interval: 100 });
  const openLive = async () => {
    // Role selectors also match sidebar names like “Live meter”.
    const s = await d.rpc("ui.snapshot", {});
    const tab = s.elements.find(e => e.role === "button" && e.name === "Live");
    await d.rpc("ui.click", { target: "path:" + tab.path });
  };
  const open = async name => {
    await click(name);
    await screen((_,s) => s.elements.some(e => e.name === "Rehearse"), "Studio rehearsal available");
    await click("Configure");
    const ready = await screen((_,s) => s.texts.includes("How to play"), "Ready shows instructions");
    await click("Cancel");
    if (!name.startsWith("Open ")) {
      await screen((_,s) => s.texts.includes("Goof running"), "Cancel restores Live");
      await click("Rehearse");
    }
    const started = await screen(r => r?.messages === 0, "private runner ready");
    return { studio: ready, started };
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
      if (user === "Ada") {
        await click("Viewer details");
        await click("Ada");
        await screen((_,s) => s.texts.includes("Moderator · Tier 2"), "choose a preset viewer");
        await click("Done");
      } else {
        await input("user", user);
      }
      await input("message", "hello");
      await click("Send test message");
      messages++;
      await screen(r => r?.messages === messages, "simulate " + user);
      const current = await privateState();
      assertEqual(current.lastRole, role, "role for " + user);
      assertEqual(current.lastTier, tier, "tier for " + user);
      assertEqual(current.lastSubscriber, tier > 0 || user === "Kai", "unknown tier remains subscribed");
      assertEqual(current.lastAuthorId, "sim:" + user.toLowerCase(), "stable viewer identity");
    }
    assertEqual((await privateState()).returning, 1, "case changes retain the same simulated viewer");
    await click("More options");
    await click("End rehearsal");
    await screen(r => !r, "end identity rehearsal");
    await click("Library");
    const { started: fresh } = await open("Open Chat Chaos Meter");
    const hint = "This chat is private. Click Send example to see the result here.";
    const resetWarning = "Starting a situation resets rehearsal progress.";
    const [first, second] = fresh.rehearsal.takes;
    assert(fresh.texts.includes(hint) && fresh.texts.includes("Send example"), "private chat teaches the available example");
    assert(fresh.texts.includes("Try a situation") && fresh.texts.includes("More options") &&
      ![first, "Step through", "Play", resetWarning].some(t => fresh.texts.includes(t)), "situations start collapsed");
    await d.rpc("settings.set", { key: "ui.language", value: "ru" });
    const ru = await screen((r,s) => r?.id === fresh.rehearsal.id && s.texts.includes("+ Событие"), "compact Russian rehearsal");
    const stage = ru.elements.find(e => e.key === "audience");
    const change = ru.elements.find(e => e.role === "button" && e.name === "Изменить");
    const event = ru.elements.find(e => e.role === "button" && e.name === "+ Событие");
    const summary = ru.elements.find(e => e.index === change?.parent);
    assert(stage && change && event && summary, "Russian placement and chat controls are present");
    const right = e => e.rect[0] + e.rect[2];
    assert(right(summary) <= right(stage) + 0.5 && right(change) <= right(stage) + 0.5 && right(change) <= event.rect[0],
      "Russian placement summary and Change stay inside the preview column, clear of the event button");
    await d.rpc("settings.set", { key: "ui.language", value: "en" });
    await screen((r,s) => r?.id === fresh.rehearsal.id && s.texts.includes("Send example"), "restore English rehearsal");
    await click("Send example");
    await screen((r,s) => r?.messages === 1 && s.texts.some(t => t.includes("meter: 1")) && !s.texts.includes(hint),
      "the first private result replaces the hint");
    await click("Try a situation");
    const situations = await screen((r,s) => r?.messages === 1 && [first, second, "Step through", "Play", resetWarning]
      .every(t => s.texts.includes(t)), "opening situations explains the reset and preserves the example");
    assertNoOverflow(situations, "compact situations");
    await click("Try a situation");
    await screen((r,s) => r?.messages === 1 && !s.texts.includes(first) && !s.texts.includes(resetWarning),
      "closing situations preserves private progress");
    await openLive();
    await screen((r,s) => r?.messages === 1 && s.texts.includes("Live controls") &&
      s.texts.includes("Start") && s.texts.includes("Starting ends rehearsal without carrying over its progress.") &&
      !s.texts.includes("Send example"),
      "Live hides private inputs and waits for an explicit Start");
    assertEqual((await d.rpc("instances.list")).instances.length, 0, "Live navigation never starts an instance");
    await click("Rehearse");
    await screen((r,s) => r?.messages === 1 && s.texts.includes("Send example"), "practice survives navigation");
    await click("More options");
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
    await screen((_, s) => s.elements.some(e => e.name === "Live meter"), "live meter appears");
    const { studio, started } = await open("Live meter");
    const privatePanel = await screen((r,s) => r && s.texts.includes("Threshold up") &&
      !s.texts.includes("Practice controls"), "rehearsal renders the approved panel");
    assertNoOverflow(privatePanel, "shared rehearsal panel");
    assert(studio.texts.some(t => t.includes("!chaos +1")), "show an actionable public chat example");
    assertNoOverflow(started, "compact rehearsal");
    assert(started.texts.includes("Stop live goof"), "live stop stays reachable during practice");
    assert(!started.elements.some(e => ["Open overlay", "Copy URL", "Add to OBS"].includes(e.name)), "live controls are separate");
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
    await input("user", "Pip");
    await click("Viewer details");
    await click("Moderator");
    await screen((_,s) => s.texts.includes("Moderator · Not subscribed"), "independent moderator role");
    await click("Tier 3");
    const profile = await screen((_,s) => s.texts.includes("Moderator · Tier 3"), "moderator can also subscribe");
    assertNoOverflow(profile, "wide viewer picker");
    await click("Done");
    await input("message", "!chaos +1");
    await click("Send test message");
    const chat = await screen((r,s) => r?.messages === 2 && s.texts.includes("Pip:") && s.texts.includes("Tier 3") && s.texts.includes("Moderator"), "named viewer and chat badges");
    assertNoOverflow(chat, "wide transcript");
    await openLive();
    await screen((r,s) => r?.id === id && s.texts.includes("Open overlay"), "operate live without replacing the private copy");
    await click("Threshold up");
    const saved = () => d.rpc("instances.get", { instanceId: "live-meter" });
    await screen((_,s) => s.texts.includes("65"), "live threshold updates the displayed binding");
    assertEqual((await saved()).state.threshold, 65, "live action reaches the running copy");
    assertEqual((await preview()).initialState.threshold, 60, "live action leaves rehearsal alone");
    await d.rpc("instances.event", { instanceId: "live-meter", event: { type: "chat", user: "Pip", text: "!chaos +1" } });
    await click("Configure");
    const noSettings = await screen((r,s) => r?.id === id && s.texts.includes("Stop live goof") &&
      s.texts.includes("This goof has no configurable settings."), "Stop remains available in Ready");
    assert(!noSettings.texts.some(t => t.includes("Saving changes resets rehearsal")), "no save warning without editable settings");
    await click("Cancel");
    const back = await screen((_,s) => s.texts.includes("Open overlay"), "Cancel returns to Live");
    const practice = back.elements.find(e => e.role === "button" && e.name === "Rehearse");
    await d.rpc("ui.click", { target: "path:" + practice.path });
    await screen((r,s) => r?.id === id && r.messages === 2 && s.texts.includes("Send example"), "return to the private copy");
    const state = (await preview()).initialState;
    assert(state.meter === 2 && state.history.some(h => h.author === "Pip"), "named chat reaches only rehearsal");
    await click("Threshold down");
    const changed = await screen((r,s) => r?.feedback === "Lower the threshold" && s.texts.includes("55"), "private binding tracks only private state");
    assertEqual((await preview()).initialState.threshold, 55, "rehearsal action changes private threshold");
    assertEqual((await saved()).state.threshold, 65, "private action leaves the live threshold alone");
    const reset = changed.elements.find(e => e.role === "button" && e.name === "Reset");
    await d.rpc("ui.click", { target: "path:" + reset.path });
    await screen(r => r?.changes.includes("meter: 0"), "practice control");
    assertEqual((await preview()).initialState.meter, 0, "practice control changes preview");
    assertEqual((await saved()).state.meter, 1, "private Reset leaves live progress intact");
    await click("Try a situation");
    await click("Step through");
    await screen((r,s) => r?.take === 0 && r.next && r.messages === 1 && s.texts.includes(r.feedback) &&
      s.texts.includes("Next step") && s.texts.includes("Resume playback") && !s.texts.includes(resetWarning),
      "stepping collapses the choices and keeps progress and transport visible");
    await click("Try a situation");
    await click(second);
    await screen((r,s) => r?.take === 0 && r.messages === 1 && s.texts.includes("Next step") &&
      s.texts.includes("Resume playback") && s.texts.includes(resetWarning), "choosing a different situation keeps the active take");
    await click("Try a situation");
    await click("Next step");
    await screen((r,s) => r?.take === 0 && r.messages === 2 && s.texts.includes(first) && s.texts.includes(r.feedback),
      "the active situation advances while the chooser is closed");
    await click("Resume playback");
    // The last two steps may finish between snapshots.
    await screen((r,s) => r?.messages === 3 && !r.playing && r.feedback.endsWith("Complete") && s.texts.includes(r.feedback),
      "resumed scenario completes");
    await click("Try a situation");
    await click("Play");
    await screen((r,s) => r?.take === 1 && r.feedback.endsWith("Complete") && s.texts.includes(second),
      "Play runs the selected situation");
    await click("More options");
    await click("Reset rehearsal");
    await screen(r => r?.messages === 0, "private state reset");
    await click("+ Event");
    const picker = await screen((_,s) => s.texts.includes("Stream offline"), "Twitch event picker");
    for (const name of ["Subscription", "Raid", "Cheer", "Channel Points", "Stream online", "Follow", "Gift subscription", "Poll", "Prediction"]) {
      assert(picker.elements.some(e => e.role === "button" && e.name === name), "can rehearse " + name);
    }
    await click("Cheer");
    await click("Send event");
    await screen((r,s) => r?.messages === 0 && r.feedback.startsWith("Cheer (500)") && s.texts.includes("Cheer: 500"),
      "a simulated cheer uses the default amount and stays out of the chat count");
    await click("Background chatter");
    await screen(r => r?.messages > 0, "background chat");
    await click("Speed: 1×");
    await screen(r => r?.chatterRate === 2, "chatter rate changes");
    await click("Stop chatter");
    await screen(r => !r?.chatter, "background chat stopped");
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
      await click("End rehearsal");
      await screen(r => !r, "preview closed");
      await socket.waitClosed(5000);
      assert(socket.closed, "ending rehearsal closes the existing private preview socket");
      assertEqual((await get(url + "?key=" + sessionKey)).status, 404, "ending rejects the old private session key");
    } finally {
      socket?.close();
    }
    assertEqual((await saved()).state.meter, 1, "live meter unchanged");
    const automation = await open("Live stop");
    assert(!automation.studio.texts.includes("Overlay placement"), "nonvisual goof skips placement");
    assert(automation.started.texts.includes("Chat & activity") && !automation.started.texts.includes("Open private preview"), "nonvisual rehearsal uses activity instead of an empty browser");
    assert(automation.started.texts.includes("This chat is private. Send a message or simulate an event.") &&
      !automation.started.texts.includes("Send example"), "manual testing stays available without exposing an example");
    await input("message", "obs-stop-secret");
    await click("Send test message");
    await screen(r => r?.changes.includes("Would stop the OBS stream"), "stream stop is simulated");
    assertEqual((await d.rpc("instances.get", { instanceId: "live-stop" })).state.chats, 0, "live automation received no rehearsal chat");
    assertEqual((await d.rpc("instances.list")).instances.length, 2, "practice never creates a durable instance");
    await click("More options");
    await click("End rehearsal");
    await screen(r => !r, "stop automation practice");
    assertEqual((await saved()).state.meter, 1, "live progress before Stop");
    await open("Live meter");
    await click("Stop live goof");
    await screen((r,s) => r && !s.texts.includes("Stop live goof"), "Stop leaves the private runner available");
    await openLive();
    await screen((r,s) => r && s.texts.includes("Resume"), "stopped instance can resume");
    await click("Resume");
    await screen((r,s) => !r && s.texts.includes("Stop live goof"), "Resume ends practice");
    assertEqual((await saved()).state.meter, 1, "Resume keeps previously saved live progress");
    await screen((_,s) => !s.pending.includes("stop:live-meter"), "Stop unlocked");
    await click("Stop live goof");
    await screen((_,s) => s.texts.includes("Start fresh") && !s.pending.includes("start:chat-chaos-meter"), "fresh start available");
    await click("Start fresh");
    await click("Cancel");
    assertEqual((await saved()).state.meter, 1, "cancel keeps progress");
    await click("Start fresh");
    const prompt = await screen((_,s) => s.confirm?.label === "Start fresh", "confirm replacing progress");
    const dialog = prompt.elements.find(e => e.role === "alertdialog");
    const accept = prompt.elements.find(e => e.role === "button" && e.name === "Start fresh" && e.path.startsWith(dialog.path + "/"));
    await d.rpc("ui.click", {target:"path:" + accept.path});
    await screen((_,s) => s.texts.includes("Stop live goof"), "start with initial state");
    assertEqual((await saved()).state.meter, 0, "fresh start uses approved initial state");
    assertEqual((await d.rpc("instances.list")).instances.length, 2, "starting fresh keeps the same instance");
  } finally {
    await d.close();
  }
}

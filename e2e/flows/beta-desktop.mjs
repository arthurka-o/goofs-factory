import { DatabaseSync } from "node:sqlite";
import { scoreFixture } from "./creation-flow.mjs";
import { change, collect } from "../../scripts/generate-release-notes.mjs";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { startServer } from "../lib/server.mjs";
import { startPostgres } from "../lib/postgres.mjs";
import { startDesktop } from "../lib/desktop.mjs";
import { startFakeTwitch } from "../lib/fake-services.mjs";
import { assert, assertEqual, assertFieldCentered, expectRpcError, freePort, sha256Hex, waitFor } from "../lib/util.mjs";

export default async function run() {
  const profile = mkdtempSync(join(tmpdir(), "goofs-beta-"));
  const twitch = await startFakeTwitch({ clientId: "n8f90kebuwa61q70177ht8ipeohfk1" });
  let activated = false, redirects = 0, checks = 0, refreshes = 0, logouts = 0;
  let nextFailure = 307;
  const reports = [];
  const ratings = [];
  let ratingBuild, ratingAccount = "twitch:12345";
  const errors = [];
  let failProvider = false, speechCalls = 0, speechMetadata;
  let rejectErrors = true;
  const server = createServer(async (req, res) => {
    const reply = (status, data = {}) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    const auth = req.headers.authorization;
    const session = {
      accountId: ratingAccount, sessionToken: "beta-session", refreshToken: "beta-refresh",
      expiresAtMs: Date.now() + 3600000,
    };
    if (req.url === "/redirect") redirects++;
    if (req.method === "GET" && req.url === "/v1/account?dailyTokens=true" && auth === "Bearer rotated") {
      return reply(200, { dailyTokens: {
        used: 37240, limit: 2000000, sharedUsed: 179044, sharedLimit: 8000000, resetsAtMs: Date.now() + 3600000,
      } });
    }
    if (req.method !== "POST") return reply(405);
    if (req.url === "/v1/beta/reports") {
      if (body.rating) {
        assertEqual(auth, "Bearer beta-session", "account-bound rating");
        ratings.push(body);
        return reply(ratings.length === 1 ? 503 : 200, { reportId: body.reportId });
      }
      if (body.kind === "error") {
        assertEqual(auth, "Bearer beta-session", "automatic report uses the signed-in session");
        errors.push(body);
        return reply(rejectErrors ? 503 : 200, { reportId: body.reportId });
      }
      if (auth !== (body.kind === "crash" ? "Bearer beta-session" : "Bearer rotated")) return reply(401);
      reports.push(body);
      if (reports.length === 1) return reply(503);
      return reply(200, { reportId: body.reportId });
    }
    if (req.url === "/v1/beta/twitch") {
      if (!["Bearer device-token", "Bearer loopback-token"].includes(auth)) return reply(401);
      if (nextFailure) {
        const status = nextFailure;
        nextFailure = status === 307 ? 503 : 0;
        if (status === 307) res.setHeader("location", "/redirect");
        return reply(status);
      }
      if (!Object.keys(body).length) checks++;
      else if (!activated && body.inviteCode === "BetaAccess") activated = true;
      else return reply(403);
      return activated ? reply(200, session) : reply(403);
    }
    if (req.url === "/v1/auth/refresh" && body.refreshToken === "beta-refresh") {
      refreshes++;
      return reply(200, { ...session, sessionToken: "rotated", refreshToken: "rotated-refresh" });
    }
    if (ratingBuild && /^\/v[12]\/gateway\/llm\/complete$/.test(req.url)) {
      const system = body.input.messages.find(m => m.role === "system")?.content || "";
      const output = { _tag: "llm.complete", text: "" };
      if (system.includes("frozen acceptance tests")) output.text = ratingBuild.tests;
      else if (body.input.tools?.length) output.toolCalls = [
        { id: "counter_logic", name: "write_file", arguments: { path: "logic.ts", content: ratingBuild.logic } },
        { id: "counter_done", name: "finish", arguments: { summary: "Ready", caveats: [] } },
      ];
      else if (req.url.startsWith("/v2/")) output.text = JSON.stringify({
        input: { kind: "chat", value: "", quote: "chats" }, viewerOverlay: false,
        name: ratingBuild.contract.name, items: ratingBuild.contract.items,
      });
      else output.text = JSON.stringify(ratingBuild.contract);
      return reply(200, {
        requestId: body.requestId, output, usage: { inputTokens: 10, outputTokens: 2, estimated: false }, finishReason: "stop",
      });
    }
    if (req.url === "/v1/gateway/tts/speak") {
      speechCalls++;
      return reply(403);
    }
    if (req.url === "/v1/gateway/llm/complete" || req.url === "/v2/gateway/llm/complete") {
      const prompt = body.input.messages.find(m => m.role === "user" && m.content?.includes("Latest message:"));
      if (prompt) speechMetadata = JSON.parse(prompt.content.split("\n").find(line => line.startsWith("{")));
      if (failProvider) return reply(429, { tag: "quota_exceeded", message: "private provider detail", retryable: false, charged: false });
      if (auth !== "Bearer rotated") return reply(401, { tag: "unauthorized", message: "rotate", retryable: false, charged: false });
      return reply(200, {
        requestId: body.requestId, output: { _tag: "llm.complete", text: "beta reply" },
        usage: { inputTokens: 10, outputTokens: 2, estimated: false }, finishReason: "stop",
      });
    }
    if (req.url === "/v1/auth/logout" && auth === "Bearer rotated") {
      logouts++;
      return reply(200);
    }
    reply(404);
  });
  let desktop, backend, pg;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const browser = join(profile, "browser-url");
    writeFileSync(join(profile, "xdg-open"), '#!/bin/sh\nprintf "%s" "$1" > "$BETA_BROWSER"\n', { mode: 0o700 });
    const env = {
      PATH: profile + ":" + process.env.PATH, BETA_BROWSER: browser,
      GOOFS_WORKSPACE: join(profile, "workspace"), GOOFS_FILE_SECRETS: "1", GOOFS_TEST_BETA_PORT: String(server.address().port),
      GOOFS_SERVER_URL: "http://127.0.0.1:1", GOOFS_TEST_LLM_ROUTES: "",
      GOOFS_TWITCH_CLIENT_ID: twitch.clientId, GOOFS_TWITCH_OAUTH_URL: twitch.oauthUrl,
      GOOFS_TWITCH_HELIX_URL: twitch.helixUrl, GOOFS_TWITCH_EVENTSUB_URL: twitch.eventSubUrl,
    };
    const start = async () => {
      desktop = await startDesktop({ profile, testMode: false, port: await freePort(), env });
      await desktop.rpc("ui.start");
    };
    const screen = (label, condition) => waitFor(async () => {
      const snap = await desktop.rpc("ui.snapshot", { waitMs: 120 });
      return condition(snap) && snap;
    }, { label, timeout: 20000 });
    const text = label => screen(label, s => s.texts.includes(label));
    const click = async label => {
      await screen(label, s => s.texts.includes(label) && !s.pending.some(key => key.startsWith("beta-")));
      await desktop.rpc("ui.click", { target: "role:button:" + label });
    };
    const ready = () => screen("activated desktop", s => s.account.connected && !s.texts.includes("Checking beta access…"));
    const checkSpeech = async () => {
      await desktop.rpc("ui.key", { key: "cmd+k" });
      await desktop.rpc("ui.setInput", { key: "palette", value: "Settings: TTS" });
      await screen("voice settings selected", s => s.paletteLabel === "Settings: TTS");
      await desktop.rpc("ui.key", { key: "Enter" });
      const voices = await screen("voice options", s => !s.palette && s.texts.includes("Install new TTS"));
      assertEqual(voices.tts.mode, "managed", "the beta preserves the selected mode");
      assert(voices.texts.includes("Choose a voice engine") && voices.texts.includes("Local") &&
        voices.texts.includes("API key") && !voices.texts.includes("Managed") &&
        !voices.texts.includes("Open AI service"), "beta speech offers local voices and API keys, not another sign-in");
      assert(voices.screen === "Settings" && voices.settingsPage === "TTS" && voices.texts.includes("3 of 5 connected") &&
        voices.elements.some(e => e.key === "integrations-toggle" && e.name === "3 of 5 connected"),
        "Settings counts model access and excludes unconfigured speech");
      const error = await expectRpcError(desktop.rpc("integrations.tts.speak", { text: "test voice" }), "not_configured");
      assert(error.message.includes("Settings > TTS") && speechCalls === 0, "speech stops before the beta gateway");
    };
    await start();
    assert((await desktop.rpc("ui.dragTitlebar")).drag, "dragging the sign-in titlebar requests a window move");
    const gate = await text("Connect Twitch");
    assert(gate.texts.includes("Sign in with Twitch, then enter your invite code if asked.") &&
      !gate.elements.some(e => e.key === "beta.invite"), "sign in before entering an invite");
    assert(!gate.texts.some(t => /device code|Twitch token|Crash and error reports/i.test(t)),
      "the welcome card has one sign-in action and no account or reporting footer");
    const locked = await desktop.rpc("ui.key", { key: "cmd+k" });
    assert(!locked.palette && locked.texts.includes("Connect Twitch"), "the command palette stays locked before sign-in");
    const quit = await desktop.rpc("ui.key", { key: "cmd+q" });
    assert(quit.shell === "Quit", "Quit works without signing in");
    await click("Русский");
    await text("Подключить Twitch");
    assert(await desktop.rpc("ui.copyText", { target: "Закрытая бета-версия" }), "select and copy Cyrillic prose");
    await desktop.close({ keepProfile: true });
    await start();
    const resumed = await text("Подключить Twitch");
    assert(!resumed.texts.includes("Получить код устройства") && resumed.texts.some(t => t.startsWith("Войдите через Twitch.") && t.includes("код приглашения")) && !resumed.texts.includes("Connect Twitch"), "the beta gate restores Russian after restart");
    await click("English");
    const recoverSignIn = async () => {
      await click("Connect Twitch");
      const waiting = await text("Finish signing in on Twitch");
      assert(!waiting.texts.includes("Get Twitch device code"), "the browser handoff waits for Twitch");
      const url = new URL(readFileSync(browser, "utf8"));
      const denied = new URL(url.searchParams.get("redirect_uri"));
      denied.searchParams.set("state", url.searchParams.get("state"));
      denied.searchParams.set("error", "access_denied");
      await fetch(denied);
      await text("Browser sign-in failed. Try again or use a code.");
      await click("Get Twitch device code");
    };
    await recoverSignIn();
    const device = await text("ABCD-1234");
    assert(device.texts.some(t => t.includes("device code at twitch.tv/activate")) &&
      !device.elements.some(e => e.key === "beta.invite"), "the device code is for Twitch activation");
    assert(await desktop.rpc("ui.copyText", { target: "key:twitch.code" }), "drag and copy selects the complete device code");
    const copied = await desktop.rpc("ui.click", { target: "role:button:Copy code" });
    assert(copied.copiedDeviceCode && copied.texts.includes("Copied"), "one-click code copy");
    await text("Could not verify beta access. Try again.");
    assertEqual(redirects, 0, "the credential exchange refuses redirects");
    await click("Try again");
    await text("Beta access is currently disabled. Try again later.");
    await click("Try again");
    await text("Enter your invite code");
    const enter = value => desktop.rpc("ui.setInput", { key: "beta.invite", value });
    await enter("WrongCode");
    await assertFieldCentered(desktop, "beta.invite");
    await click("Redeem code");
    const refused = await text("Code not accepted. Check the code or contact the beta organizer.");
    assert(!JSON.stringify(refused).includes("WrongCode") && !refused.account.connected, "failed invite cleared");
    await enter("BetaAccess");
    await click("Redeem code");
    const fixture = JSON.parse(readFileSync(new URL("../fixtures/changelog.json", import.meta.url), "utf8"));
    const prs = [
      change({ number: 103, title: "ci: cache build tools" }),
      change({ number: 102, title: "feat: show release notes", body: "## What changed\nCatch up on updates.\n## Verification\nTest details" }),
      change({ number: 105, title: "Fix button spacing", labels: [{ name: "minor-fix" }] }),
      change({ number: 104, title: "Fix a typo", labels: [{ name: "minor-fix" }] }),
    ];
    const notes = await collect("0.3.7", fixture.slice(2), prs, async batch => {
      assertEqual(batch[1].description, "Catch up on updates.", "send only the PR summary");
      return [{ pr: 103, kind: "internal" }, { pr: 102, ...fixture[0] },
        ...[105, 104].map(pr => ({ pr, ...fixture[0], kind: "fixed" }))];
    });
    assertEqual(notes, fixture, "packaged history includes translated changes and skips internal PRs");
    const dialog = s => s.elements.some(e => e.key === "changelog-dialog");
    const home = await ready();
    assert(!dialog(home) && home.screen === "Dashboard", "fresh invite opens directly on Home");
    assert(activated && checks === 1, "Twitch access checked before redemption");
    const example = await screen("private example on Home", s => s.screen === "Dashboard" &&
      s.elements.some(e => e.role === "button" && e.name === "Open Tomato Throw"));
    assert(example.texts.includes("Or try one in private") && example.texts.includes("Try it") &&
      example.elements.some(e => e.key === "dashboard-build" && e.disabled), "first visit offers a private example before an idea is entered");
    await desktop.rpc("ui.click", { target: "role:button:Open Tomato Throw" });
    const setup = await screen("first setup from Home", s => s.screen === "Goof Studio" &&
      s.focus.goofId === "tomato-throw" && s.elements.some(e => e.key === "setup-choice:tomato"));
    assert(!setup.instances.length && !setup.creation.length && !setup.rehearsal, "opening setup leaves creation, rehearsal and live runs idle");
    await click("Home");
    await screen("return to the Home prompt", s => s.screen === "Dashboard" && s.elements.some(e => e.key === "dashboard.prompt"));
    await checkSpeech();
    await desktop.rpc("settings.set", { key: "integration.tts.mode", value: "managed" });
    await desktop.close({ keepProfile: true });
    await start();
    assert(!dialog(await ready()), "the first restart keeps the fresh install baseline");
    assertEqual(checks, 2, "restart resumes with Twitch and no invite");
    await checkSpeech();
    const llm = await desktop.rpc("llm.complete", { prompt: "hello beta" });
    assert(llm.text === "beta reply" && llm.mode === "managed" && refreshes === 1, "managed generation retries with a rotated session");
    await desktop.rpc("ui.key", { key: "cmd+k" });
    await desktop.rpc("ui.setInput", { key: "palette", value: "Settings: Twitch" });
    await screen("Twitch settings selected", s => s.paletteLabel === "Settings: Twitch");
    await desktop.rpc("ui.key", { key: "Enter" });
    await text("37 240 / 2 000 000");
    await text("179 044 / 8 000 000");
    const feedback = key => desktop.rpc("ui.click", { target: "key:feedback-" + key });
    const describe = value => desktop.rpc("ui.setInput", { key: "feedback.message", value });
    for (const [width, chromeLeading, chromeTrailing, neighbor] of [
      [460, 0, 0, "global-search"], [459, 0, 0, "integrations-toggle"],
      [598, 0, 138, "global-search"], [598, 139, 0, "integrations-toggle"],
      [598, 0, 139, "integrations-toggle"],
    ]) {
      const { elements } = await desktop.rpc("ui.resize", { width, height: 800, chromeLeading, chromeTrailing });
      const buttons = elements.filter(e => e.key === "feedback-open");
      assertEqual(buttons.length, 1, "one feedback button at " + width);
      assert(elements.some(e => e.key === neighbor && e.parent === buttons[0].parent),
        "feedback sits beside " + neighbor + " at " + width);
    }
    await feedback("open");
    await text("Remove screenshot");
    await describe("discard this");
    await feedback("cancel");
    assertEqual(reports.length, 0, "capture and cancellation stay local");
    await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    await feedback("open");
    await text("Remove screenshot");
    await describe("Window will not move");
    const form = await text("Send feedback");
    assert(!form.texts.some(t => /diagnostics/i.test(t)) && !form.elements.some(e => e.key === "feedback-diagnostics"),
      "feedback has no diagnostics section");
    await feedback("send");
    await text("Retry");
    await feedback("send");
    await text("Feedback sent");
    assertEqual(reports.length, 2, "one manual retry");
    assertEqual(JSON.stringify(reports[0]), JSON.stringify(reports[1]), "retry keeps the reviewed payload and ID");
    const report = reports[0];
    assert(report.kind === "feedback" && report.message === "Window will not move" &&
      report.diagnostics.screen === "settings", "included feedback details");
    assertEqual(Buffer.from(report.screenshotPng.join(""), "base64").subarray(1, 4).toString(), "PNG", "app screenshot");
    assert(!JSON.stringify(report.diagnostics).includes("BetaAccess"), "diagnostics exclude invitation");
    await click("Done");
    await feedback("open");
    await text("Remove screenshot");
    await feedback("remove");
    await describe("Without screenshot");
    await feedback("send");
    await text("Feedback sent");
    assertEqual(Object.keys(reports[2]).sort(), ["diagnostics", "kind", "message", "reportId"],
      "removing the screenshot keeps feedback diagnostics");
    assertEqual(reports[2].diagnostics.screen, "settings", "diagnostics describe the reviewed screen");
    await click("Done");
    await click("Sign out");
    const signedOut = await text("Connect Twitch");
    assert(!signedOut.account.connected && !signedOut.twitchConnected && logouts === 1, "both sessions ended");
    nextFailure = 401;
    await recoverSignIn();
    await text("Your Twitch session is no longer valid. Connect again.");
    rmSync(browser, { force: true });
    await click("Connect Twitch");
    await text("Finish signing in on Twitch");
    const url = new URL(readFileSync(browser, "utf8"));
    assertEqual(url.searchParams.get("code_challenge_method"), "S256", "browser PKCE");
    assertEqual(url.searchParams.get("redirect_uri"), "http://localhost:47931", "desktop callback");
    const callback = new URL(url.searchParams.get("redirect_uri"));
    callback.searchParams.set("state", url.searchParams.get("state"));
    callback.searchParams.set("code", "test-login");
    assertEqual((await fetch(callback)).status, 200, "Twitch callback");
    await ready();
    assertEqual(checks, 3, "returning Twitch account signs in without a second invite");
    const general = async () => {
      await desktop.rpc("ui.key", { key: "cmd+k" });
      await desktop.rpc("ui.setInput", { key: "palette", value: "Settings: General" });
      await screen("General settings", s => s.paletteLabel === "Settings: General");
      await desktop.rpc("ui.key", { key: "Enter" });
      await text("Crash and error reports");
    };
    const account = "http://127.0.0.1:" + env.GOOFS_TEST_BETA_PORT + "\0twitch:12345";
    const stem = join(profile, "beta-analytics-" + sha256Hex(account));
    const consent = stem + ".consent", pending = stem + ".pending";
    assert(!existsSync(consent), "no explicit diagnostics preference");
    await desktop.close({ keepProfile: true });
    const marker = { id: randomUUID(), run: randomUUID(), version: "0.3.2", screen: "studio", site: "abcdef123456" };
    writeFileSync(pending, JSON.stringify(marker));
    await start();
    await ready();
    await waitFor(() => reports.length === 4 && !existsSync(pending), { label: "acknowledged crash after restart" });
    const crash = reports[3];
    assert(crash.kind === "crash" && crash.reportId === marker.id && crash.diagnostics.events[1] === "site_" + marker.site,
      "crash grouped by site");
    assertEqual(Object.keys(crash).sort().join(","), "diagnostics,kind,reportId", "no feedback attachments in automatic reports");
    await general();
    writeFileSync(pending, JSON.stringify(marker));
    await click("Off");
    await waitFor(() => existsSync(consent) && !existsSync(pending), { label: "opting out clears queued reports" });
    assertEqual(readFileSync(consent, "utf8"), "no", "explicit opt-out");
    await desktop.close({ keepProfile: true });
    writeFileSync(pending, JSON.stringify({ ...marker, id: randomUUID() }));
    await start();
    await ready();
    await general();
    await click("On");
    await waitFor(() => readFileSync(consent, "utf8") === "yes" && !existsSync(pending), { label: "enable after restart" });
    assertEqual(reports.length, 4, "no crash sent while opted out");

    await desktop.rpc("settings.set", { key: "beta.changelog.seen", value: "[]" });
    await desktop.rpc("settings.set", { key: "ui.language", value: "ru" });
    await desktop.close({ keepProfile: true });
    env.GOOFS_OBS_RUNNING = "1";
    await start();
    await text("Главная");
    assert(!dialog(await ready()), "running OBS defers unread changes");
    await desktop.close({ keepProfile: true });
    env.GOOFS_OBS_RUNNING = "0";
    await start();
    const update = await screen("Russian release notes", dialog);
    const checkOrder = (snapshot, lang) => {
      const titles = [notes[0], notes[2], notes[1]].map(note => note[lang].title);
      assertEqual(snapshot.texts.filter(text => titles.includes(text)), titles, "one group after all individual changes");
    };
    checkOrder(update, "ru");
    assert(update.account.connected && update.texts.includes("Что нового") &&
      notes.every(entry => update.texts.includes(entry.ru.title) && update.texts.includes(entry.ru.body)),
    "skipped updates show new and older notes in the saved language");
    await desktop.rpc("ui.key", { key: "Escape" });
    await screen("dismissed notes", s => !dialog(s));
    await desktop.rpc("settings.set", { key: "ui.language", value: "en" });
    await desktop.close({ keepProfile: true });
    await start();
    assert(!dialog(await ready()), "same release stays quiet after restart");
    await general();
    await click("What’s new");
    const history = await screen("reopened notes", dialog);
    checkOrder(history, "en");
    assert(notes.slice(0, 2).every(entry => history.texts.includes(entry.en.title) && history.texts.includes(entry.en.body)),
      "General settings reopens notes in English");
    await click("Done");
    await screen("back to General", s => !dialog(s) && s.texts.includes("Language"));
    await desktop.rpc("settings.set", { key: "beta.changelog.seen", value: JSON.stringify(notes.slice(1).map(n => n.id)) });
    await desktop.close({ keepProfile: true });
    await start();
    const latest = await screen("only the latest change", dialog);
    assert(latest.texts.includes(notes[0].en.title) && !latest.texts.includes(notes[1].en.title),
      "already seen changes stay out of automatic notes");
    await desktop.rpc("ui.key", { key: "Enter" });
    await screen("keyboard dismissal", s => !dialog(s));
    assertEqual(errors.length, 0, "authentication and feedback failures stay out of automatic reports");
    failProvider = true;
    const logic = join(profile, "resources", "goofs", "chat-chaos-meter", "logic.ts");
    const good = readFileSync(logic);
    writeFileSync(logic, "invalid syntax in private source!");
    await desktop.rpc("ui.click", { target: "role:button:Library" });
    await screen("bundled goof", s => s.elements.some(e => e.name === "Open Chat Chaos Meter"));
    await desktop.rpc("ui.click", { target: "role:button:Open Chat Chaos Meter" });
    await waitFor(() => errors.length === 1, { label: "failed launch reaches the server", timeout: 15000 });
    writeFileSync(logic, good);
    const failCreation = async () => {
      const { id } = await desktop.rpc("creation.start", { description: "private score counter prompt" });
      await screen("managed generation failed", s => s.creation.some(job => job.id === id && job.stage === "failed"));
    };
    await failCreation();
    assertEqual(Object.keys(speechMetadata).sort(), ["decisions", "platforms"],
      "the first planning turn keeps speech readiness and installed voices on the desktop");
    await waitFor(() => errors.length === 2, { label: "generation failure right after launch failure", timeout: 5000 });
    assertEqual(errors.map(r => r.diagnostics.events[0]), ["goof_start_failed", "creation_failed"], "distinct failures");
    assertEqual(errors.map(r => r.diagnostics.events[2]), ["setup", "budget_exceeded"], "safe host error types");
    assert(errors[0].diagnostics.events.includes("cause_installed_goof_failed_checks"),
      "setup failure identifies the failed check");
    assert(errors[1].diagnostics.events.includes("op_create_goof") &&
      errors[1].diagnostics.events.includes("cause_budget_exceeded"), "provider failure uses a safe explanation");
    for (const error of errors) {
      assertEqual(Object.keys(error).sort(), ["diagnostics", "kind", "reportId"], "no attachments");
      assert(!JSON.stringify(error).includes("private"), "no prompt, provider message or source");
    }
    const queued = errors.map(r => stem + "." + r.diagnostics.events[0]);
    for (const file of queued) {
      assert(!readFileSync(file, "utf8").includes("private"), "pending errors omit user content");
    }
    rejectErrors = false;
    await desktop.close({ keepProfile: true });
    const other = join(profile, "beta-analytics-" + sha256Hex(account.replace("12345", "54321")) + ".creation_failed");
    const otherMarker = JSON.stringify({ ...marker, id: randomUUID() });
    writeFileSync(other, otherMarker);
    writeFileSync(stem + ".app_error", JSON.stringify({ ...marker, reason: "private source" }));
    writeFileSync(pending, JSON.stringify({ ...marker, id: randomUUID(), recent: ["private_source"] }));
    await start();
    await ready();
    await waitFor(() => errors.length === 4, { label: "retry after sign-in" });
    for (const first of errors.slice(0, 2)) {
      assertEqual(errors.slice(2).find(r => r.reportId === first.reportId), first, "stable retry payload");
    }
    await waitFor(() => queued.every(file => !existsSync(file)), { label: "receipts clear pending errors" });
    assertEqual(reports.length, 4, "unrecognized history in a pending crash stays local");
    rejectErrors = true;
    await failCreation();
    await waitFor(() => errors.length === 5 && existsSync(queued[1]), { label: "pending error before opt-out" });
    await failCreation();
    await general();
    await click("Off");
    await waitFor(() => readFileSync(consent, "utf8") === "no", { label: "disable automatic errors" });
    await waitFor(() => !existsSync(queued[1]), { label: "opting out clears pending errors" });
    await desktop.close({ keepProfile: true });
    await start();
    await ready();
    await failCreation();
    assertEqual(errors.length, 5, "no automatic delivery while opted out");
    assertEqual(readFileSync(other, "utf8"), otherMarker, "retry and opt-out leave another account's sample untouched");
    assert(queued.every(file => !existsSync(file)), "no automatic collection while opted out");
    await desktop.close({ keepProfile: true });
    ratingBuild = scoreFixture();
    const startRating = async () => {
      await start();
      await desktop.rpc("ui.resize", { width: 1280, height: 800 });
      await ready();
    };
    await startRating();
    const key = name => desktop.rpc("ui.click", { target: "key:" + name });
    const set = (key, value) => desktop.rpc("ui.setInput", { key, value });
    const button = name => desktop.rpc("ui.click", { target: "role:button:" + name });
    const request = "chats raise the score";
    await set("dashboard.prompt", request);
    await key("dashboard-build");
    const plan = await text("Approve & build");
    const jobId = plan.creation.find(j => j.stage === "awaiting_contract").id;
    await key("creation-approve:" + jobId);
    const delivered = await text("Open goof");
    assert(!delivered.texts.includes("Rate goof"), "delivery is too early to ask");
    await button("Open goof");
    const rehearse = async () => {
      const studio = await screen("opened score", s => s.screen === "Goof Studio" && s.focus.goofId === "chats-raise-the-score");
      if (studio.workspace === "Configure") await key("cancel-setup");
      await screen("private rehearsal", s => s.rehearsal && s.elements.some(e => e.key === "practice.message"));
    };
    await rehearse();
    for (const n of [1, 2]) {
      await set("practice.message", "private-rehearsal-" + n);
      await button("Send test message");
      const used = await screen("rehearsal input " + n, s => s.rehearsal?.messages === n);
      assertEqual(used.texts.includes("Rate goof"), n === 2, "prompt only after repeated use");
    }
    await key("rating-later");
    await screen("quiet rehearsal", s => !s.texts.includes("Rate goof"));
    assertEqual(ratings.length, 0, "dismissal sends nothing");
    await desktop.close({ keepProfile: true });
    const jobDb = new DatabaseSync(join(profile, "goofs.db"));
    try {
      const newer = jobDb.prepare(`INSERT INTO creation_jobs (id, draft_id, stage, request_json, created_at, updated_at)
        SELECT ?, ?, 'cancelled', request_json, created_at + ?, updated_at + ? FROM creation_jobs WHERE id = ?`);
      for (let i = 1; i <= 65; i++) newer.run(randomUUID(), randomUUID(), i, i, jobId);
    } finally {
      jobDb.close();
    }
    await startRating();
    const reopen = async () => {
      await button("Library");
      await screen("installed score", s => s.elements.some(e => e.name === "Open Score Counter"));
      await button("Open Score Counter");
      await rehearse();
    };
    await reopen();
    assert(!(await desktop.rpc("ui.snapshot")).texts.includes("Rate goof"), "dismissal survives restart");
    await key("studio-options");
    const menu = await screen("older installation", s => s.elements.some(e => e.key === "studio-options-list"));
    assert(!menu.creation.some(j => j.id === jobId), "the job is outside Workbench's recent history");
    assert(menu.texts.includes("Rate goof"), "older installations can still be rated");
    await click("Rate goof");
    const emptyRating = await text("Loved it");
    assert(emptyRating.elements.some(e => e.key === "feedback-send" && e.disabled), "no default rating");
    assertEqual(emptyRating.elements.filter(e => e.role === "radio").length, 4, "four rating choices");
    await key("rating-changes");
    await set("feedback.message", "Let me undo the last point");
    await key("feedback-send");
    await text("Retry");
    await key("feedback-send");
    await text("Rating sent");
    assertEqual(ratings.length, 2, "one manual retry");
    assert(!ratings[1].screenshotPng, "no screenshot attached to a rating");
    assertEqual(ratings[1], ratings[0], "same report ID and exact evidence on retry");
    const { message, rating, diagnostics } = ratings[1];
    const job = await desktop.rpc("creation.get", { jobId });
    assertEqual(message, "Let me undo the last point", "optional rating comment");
    assertEqual(rating.jobId, jobId, "source job");
    assertEqual(rating.treeSha256, job.result.treeSha256, "exact installed version");
    assertEqual(rating.request, request, "creation prompt");
    assertEqual(rating.context, "rehearsal", "private use");
    assertEqual(rating.interactions, 2, "actual inputs");
    assertEqual(rating.approved, job.contract.items.map(i => i.text), "approved specification");
    assert(rating.calls.length && rating.stages.includes("model_call") && diagnostics.version, "generation and version evidence");
    assert(rating.harness && !rating.isRevision && rating.contractRevision === job.contractRevision &&
      rating.checks.some(c => c.kind === "verification" && c.ok && c.testsOk && c.digestMatches) &&
      rating.checks.some(c => c.kind === "workspace.write"), "harness, builder and independent verification evidence");
    const logicFile = rating.source.find(f => f.path === "logic.ts");
    assertEqual(logicFile.content.join(""), readFileSync(join(profile, "workspace", "goofs", rating.goofId, "logic.ts"), "utf8"), "generated logic");
    assert(!/private-rehearsal|beta-session|BetaAccess|screenshotPng/.test(JSON.stringify(ratings)), "no rehearsal chat, credentials or screenshot");
    const instanceId = "rated-counter";
    await desktop.rpc("instances.create", { goofId: rating.goofId, id: instanceId });
    await desktop.rpc("instances.start", { instanceId });
    for (const text of ["first-private-input", "second-private-input"]) {
      await desktop.rpc("instances.event", { instanceId, event: { type: "chat", user: "private-name", text } });
    }
    await screen("simulated Live interaction", s => s.instances.some(i => i.id === instanceId && i.state.score === 2));
    await key("studio-options");
    const running = await screen("options while running", s => s.elements.some(e => e.key === "studio-options-list"));
    assert(!running.texts.includes("Change rating") && !running.texts.includes("Rate goof"), "never interrupt a run");
    await desktop.rpc("ui.key", { key: "Escape" });
    await desktop.rpc("instances.stop", { instanceId });
    await screen("live run stopped", s => s.instances.some(i => i.id === instanceId && i.status !== "running"));
    await key("studio-options");
    await click("Change rating");
    await key("rating-loved");
    await key("feedback-send");
    await waitFor(() => ratings.length === 3, { label: "second opinion" });
    assertEqual(ratings[2].rating.context, "live", "Live use supersedes rehearsal");
    assert(!JSON.stringify(ratings[2]).includes("private-"), "live chat stays local");
    assert(ratings[2].rating.verdict === "loved" && ratings[2].reportId !== ratings[0].reportId, "new rating keeps history");
    await screen("rating update finished", s => !s.elements.some(e => e.key === "feedback-dialog"));
    await desktop.close({ keepProfile: true });
    ratingAccount = "twitch:54321";
    await startRating();
    await reopen();
    for (const n of [1, 2]) {
      await button("Send example");
      await screen("new account rehearsal " + n, s => s.rehearsal?.messages === n);
    }
    await key("studio-options");
    const switched = await screen("another account", s => s.elements.some(e => e.key === "studio-options-list"));
    assert(!switched.texts.includes("Rate goof") && !switched.texts.includes("Change rating"),
      "another signed-in streamer cannot send this job's request and source");
    ratingAccount = "twitch:12345";
    await desktop.close({ keepProfile: true });
    desktop = null;
    ratingBuild = null;
    pg = await startPostgres();
    backend = await startServer({
      databaseUrl: pg.url("beta_connected"),
      env: {
        BETA_TWITCH_CLIENT_ID: twitch.clientId, TEST_TWITCH_PORT: new URL(twitch.oauthUrl).port,
        GATEWAY_FAKE_UPSTREAM: "true", LLM_PROVIDER: "opencode-go", BETA_INFERENCE_ENABLED: "true",
      },
    });
    const seed = await fetch(backend.base + "/test/beta/invites", {
      method: "POST", headers: { "content-type": "application/json", "x-test-key": backend.testControlKey },
      body: JSON.stringify({ seed: sha256Hex("betaconnected") }),
    });
    assertEqual(seed.status, 200, "seed integration invite");
    env.GOOFS_TEST_BETA_PORT = new URL(backend.base).port;
    await start();
    await text("Enter your invite code");
    await enter("BetaConnected");
    await click("Redeem code");
    await ready();
    await feedback("open");
    await text("Remove screenshot");
    await describe("Real server transport");
    await feedback("send");
    await text("Feedback sent");
    await click("Done");
    const completion = await desktop.rpc("llm.complete", { prompt: "hello managed beta" });
    assert(completion.mode === "managed" && completion.text.includes("deepseek-v4.1-flash"),
      "the real beta server accepts the desktop session and serves the metered fake provider");
    await checkSpeech();
    await desktop.rpc("ui.click", { target: "Local" });
    await screen("local speech needs a voice", s => s.tts.mode === "local" && s.texts.includes("Local · no model installed"));
    await desktop.rpc("ui.click", { target: "API key" });
    await screen("speech vendor setup", s => s.tts.mode === "byok" && s.texts.includes("ElevenLabs"));
    await expectRpcError(desktop.rpc("tts.speak", { mode: "managed", text: "test voice" }), "not_configured");
    const db = postgres(pg.url("beta_connected"), { max: 1 });
    try {
      await db`UPDATE beta_daily_limits SET user_limit = 0`;
      await failCreation();
      const report = await waitFor(async () => (await db`
        SELECT diagnostics, message, screenshot_png FROM beta_reports WHERE kind='error'
      `)[0], { label: "failed generation recorded in PostgreSQL" });
      assertEqual(report.diagnostics.events[0], "creation_failed", "production report parser accepts the category");
      assert(!report.message && !report.screenshot_png, "automatic errors have no user content");
      await desktop.rpc("ui.click", { target: "role:button:Library" });
      await screen("Tomato Throw", s => s.elements.some(e => e.name === "Open Tomato Throw"));
      await desktop.rpc("ui.click", { target: "role:button:Open Tomato Throw" });
      await screen("Tomato image selector", s => s.focus.goofId === "tomato-throw" && s.elements.some(e => e.key === "setup-choice:tomato"));
      await desktop.rpc("ui.click", { target: "key:setup-choice:tomato" });
      await screen("custom image option", s => s.elements.some(e => e.role === "option" && e.name === "Choose my own image…"));
      await desktop.rpc("ui.click", { target: "role:option:Choose my own image…" });
      await screen("image import path", s => s.elements.some(e => e.key === "media.path") &&
        s.elements.some(e => e.name === "Import path" && e.disabled));
      const file = join(profile, "private-viewer-secret.png");
      const importImage = async () => {
        await desktop.rpc("ui.setInput", { key: "media.path", value: file });
        await click("Import path");
        await screen("media refusal", s => !s.pending.includes("import-media") &&
          s.toasts.some(t => t.title === "Media not assigned"));
      };
      const samples = () => db`
        SELECT diagnostics, message, screenshot_png FROM beta_reports
        WHERE kind='error' AND diagnostics->'events'->>0='app_error' ORDER BY created_at_ms
      `;
      await importImage();
      const missing = await waitFor(async () => (await samples())[0], { label: "missing file report" });
      const { events } = missing.diagnostics;
      assert(events.includes("op_import_media") && events.includes("studio_media") &&
        events.includes("cause_file_not_found") && events.includes("detail_choose_a_regular_file_on_this_computer"),
        "report explains the missing image with the approved error message");
      assert(events.includes("message_media_not_assigned") && events.includes("recent_library") && events.includes("recent_import_image") &&
        missing.diagnostics.screen === "studio", "report includes the operation history and screen");
      writeFileSync(file, "private chat and credential");
      await importImage();
      const format = await waitFor(async () => (await samples())[1], { label: "second cause at same site" });
      assertEqual(format.diagnostics.events[1], events[1], "same source line");
      assert(format.diagnostics.events.includes("cause_unsupported_image_format"), "format failure is distinct");
      const origin = sample => sample.diagnostics.events.find(e => /^origin_[a-f0-9]{12}$/.test(e));
      assert(origin(missing) && origin(format) && origin(missing) !== origin(format), "two distinct underlying error sites");
      await importImage();
      writeFileSync(file, Buffer.alloc(8 * 1024 * 1024 + 1));
      await importImage();
      const large = await waitFor(async () => (await samples())[2], { label: "oversized image report" });
      assert(large.diagnostics.events.includes("cause_input_exceeds8_mib"), "duplicate is suppressed before size failure");
      for (const sample of [missing, format, large]) {
        assert(!sample.message && !sample.screenshot_png && !JSON.stringify(sample).includes("private"),
          "automatic samples exclude names, paths, file content and attachments");
      }
    } finally {
      await db.end();
    }
  } finally {
    await desktop?.close();
    await backend?.stop();
    pg?.stop();
    await twitch.close();
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

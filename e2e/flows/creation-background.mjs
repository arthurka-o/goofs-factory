import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, expectRpcError, tempDir, waitFor } from "../lib/util.mjs";
import { scoreBuildScripts } from "./creation-flow.mjs";

const GOOF_ID = "chats-raise-the-score";
const GOOF_NAME = "Score Counter";
const PROMPT = "chats raise the score";
const BUILD_DELAY_MS = 8000;

export default async function run() {
  const profile = tempDir("goofs-e2e-creation-background-");
  const desktop = await startDesktop({ profile, env: scoreBuildScripts(profile, BUILD_DELAY_MS) });
  try {
    await desktop.rpc("agent.session.create", { kind: "app", title: "Planning" });
    await desktop.rpc("ui.start");
    const initial = await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    assert(initial.screen === "Dashboard", "the headless Rune UI starts on Home");
    const snapshot = async () => desktop.rpc("ui.snapshot", { waitMs: 80 });
    const waitUi = (predicate, label, timeout = 30000) =>
      waitFor(async () => {
        const current = await snapshot();
        return predicate(current) ? current : null;
      }, { timeout, interval: 100, label });
    const jobRow = (snap, id) => (snap.creation || []).find((row) => row.id === id);
    const installed = async () =>
      (await desktop.rpc("goofs.list")).goofs.find((goof) => goof.id === GOOF_ID) ?? null;
    const eventKinds = async (id) =>
      (await desktop.rpc("creation.events", { jobId: id })).events.map((event) => event.kind);

    await desktop.rpc("ui.click", { target: "role:button:Workbench" });
    const empty = await waitUi(s => s.screen === "Workbench" &&
      s.texts.includes("Describe your idea on Home, then review and approve it here."), "empty Workbench with a saved session");
    assert(!empty.texts.includes("Planning") && !empty.texts.includes("Recent work") &&
      !empty.elements.some(e => e.name === "Open session: Planning"), "a saved agent session creates no Workbench entry");
    await desktop.rpc("ui.click", { target: "key:workbench-new" });
    await waitUi(s => s.screen === "Dashboard", "New goof remains available with saved sessions");

    await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: PROMPT });
    await desktop.rpc("ui.click", { target: "key:dashboard-build" });
    const review = await waitUi(
      (snap) => snap.screen === "Workbench" &&
        (snap.creation || []).some((row) => row.mode === "create" && row.stage === "awaiting_contract"),
      "the creation contract waits for approval"
    );
    const jobId = review.creation.find((row) => row.mode === "create").id;
    assert(review.texts.includes("Review the plan") && review.texts.includes("Approve & build"),
      "the Workbench waits for the streamer to approve the contract");
    const prompt = review.elements.find(e => e.text === PROMPT);
    const approve = review.elements.find(e => e.key === "creation-approve:" + jobId);
    const thread = review.elements.find(e => e.name === "Conversation" && e.role === "region");
    assert(thread && approve.path.startsWith(thread.path + "/") && approve.target[1] > prompt.target[1] &&
      Math.abs(approve.target[0] - prompt.target[0]) < 2, "approval follows the prompt in the same column");
    assertEqual(await installed(), null, "no goof is installed before the contract is approved");
    const beforeApprove = await eventKinds(jobId);
    assert(!beforeApprove.includes("contract_approved") && !beforeApprove.includes("build_started"),
      "no build starts before approval");

    await desktop.rpc("ui.click", { target: "key:creation-approve:" + jobId });
    const building = await waitUi((snap) => jobRow(snap, jobId)?.stage === "building", "the approved build is in flight");
    assert(building.screen === "Workbench" && !building.elements.some((row) => row.name === "Approve & build"),
      "approving removes the approval action while the build runs");
    assert(building.texts.includes("Recent work") && !building.texts.includes("Planning") &&
      !building.texts.includes("AGENT SESSIONS") && !building.texts.includes("TRANSCRIPT"),
      "the in-flight job stays visible without agent sessions or transcripts");
    const progress = building.elements.find(e => e.key === "workbench-progress");
    const card = snap => snap.elements.find(e => e.key === "workbench-plan");
    const busy = building.elements.find(e => e.key === "workbench-card-busy");
    assert(card(review) && card(building) && busy?.path.startsWith(card(building).path + "/") &&
      Math.abs(card(review).target[0] - card(building).target[0]) < 2 && building.texts.includes(GOOF_NAME),
      "the named plan stays put while its activity indicator runs");
    assert(progress && Math.abs(progress.target[0] - prompt.target[0]) < 2 &&
      building.texts.includes("Building your goof…") && !building.texts.includes("Working…") &&
      !building.texts.includes("Building"), "one build status replaces approval in the conversation");
    await expectRpcError(desktop.rpc("creation.approve", { jobId }), "invalid_state");
    await desktop.rpc("ui.click", { target: "key:workbench-recent" });
    const recent = await waitUi(s => s.elements.some(e => e.key === "workbench-job:" + jobId), "in-flight job in Recent work");
    assert(recent.texts.includes("Building") && !recent.texts.includes("Planning") &&
      !recent.elements.some(e => e.name?.startsWith("Open session:")), "only goof work appears in the picker");
    await desktop.rpc("ui.click", { target: "key:workbench-job:" + jobId });
    await waitUi(s => !s.elements.some(e => e.key === "workbench-dialog") && jobRow(s, jobId)?.stage === "building",
      "choosing the running job returns to its progress");

    await desktop.rpc("ui.click", { target: "role:button:Library" });
    const library = await waitUi(snap => snap.screen === "Library", "navigate to Library during generation");
    assertEqual(jobRow(library, jobId)?.stage, "building", "the approved job is still building in Library");
    assert(!library.goofs.some((goof) => goof.id === GOOF_ID), "an unfinished build is not listed in the Library");

    await desktop.rpc("ui.click", { target: "role:button:Settings" });
    const settings = await waitUi(snap => snap.screen === "Settings" && snap.texts.includes("Version"),
      "navigate to Settings during generation");
    assertEqual(jobRow(settings, jobId)?.stage, "building", "Settings reports the same in-flight job");

    const completed = await waitUi(
      (snap) => snap.screen === "Settings" && jobRow(snap, jobId)?.stage === "done" &&
        snap.goofs.some((goof) => goof.id === GOOF_ID),
      "the build completes while Settings stays open",
      40000
    );
    assertEqual(completed.creation.filter((row) => row.mode === "create").length, 1, "the run created a single job");
    assert(jobRow(completed, jobId).result.goofId === GOOF_ID, "the same job delivers the installed goof");

    const kinds = await eventKinds(jobId);
    assertEqual(kinds.filter((kind) => kind === "contract_approved").length, 1, "the job was approved exactly once");
    assertEqual(kinds.filter((kind) => kind === "build_started").length, 1, "the job started building exactly once");
    assertEqual(kinds.filter(kind => kind === "delivered").length, 1, "the job delivers once");
    await expectRpcError(desktop.rpc("creation.approve", { jobId }), "invalid_state");

    const goof = await installed();
    assert(goof && goof.version, "the build installed the goof with a version");
    const manifest = JSON.parse(readFileSync(join(profile, "workspace", "goofs", GOOF_ID, "goof.json"), "utf8"));
    assertEqual(manifest.goofApi, 1, "the delivered source names its Goof API");
    assertEqual(goof.goofApi, manifest.goofApi, "the library reads the delivered API");
    assertEqual(goof.version, manifest.version ?? "0.0.0", "the installed version matches the delivered manifest");

    await desktop.rpc("ui.click", { target: "role:button:Library" });
    const reopenedLibrary = await waitUi(
      (snap) => snap.screen === "Library" &&
        snap.elements.some((row) => row.role === "button" && row.name === "Open " + GOOF_NAME),
      "the installed goof appears in the Library"
    );
    assert(reopenedLibrary.goofs.some(g => g.id === GOOF_ID && g.version === goof.version), "Library lists the installed version");
    await desktop.rpc("ui.click", { target: "key:library-manage-" + GOOF_ID });
    await waitUi(s => s.elements.some(e => e.key === "library-details"), "the installed goof has a Details action");
    await desktop.rpc("ui.click", { target: "key:library-details" });
    await waitUi(s => s.elements.some(e => e.role === "dialog" && e.name === GOOF_NAME) &&
      s.texts.includes("Version") && s.texts.includes(goof.version), "Library details show the installed version");
    await desktop.rpc("ui.click", { target: "key:dialog-close" });
    await desktop.rpc("ui.click", { target: "role:button:Open " + GOOF_NAME });
    const studio = await waitUi(s => s.screen === "Goof Studio" && s.focus.goofId === GOOF_ID &&
      (s.workspace === "Configure" || s.rehearsal?.goofId === GOOF_ID),
      "reopening Studio for the same goof");
    const opened = studio.goofs.find(row => row.id === studio.focus.goofId);
    assert(studio.elements.some(e => e.key === "studio-name" && e.text?.includes(GOOF_NAME)) && opened.version === goof.version,
      "Studio opens the installed goof version");
    if (studio.workspace !== "Configure") await desktop.rpc("ui.click", { target: "key:configure" });
    await waitUi(s => s.elements.some(e => e.key === "studio-options" && e.name === "Setup options"), "Configure opens");
    await desktop.rpc("ui.click", { target: "key:studio-options" });
    await waitUi(s => s.elements.some(e => e.role === "button" && e.name === "Ask for a change"),
      "the reopened Studio offers changes in Setup options");
    await desktop.rpc("ui.key", { key: "Escape" });
    await waitUi(s => !s.elements.some(e => e.key === "studio-options-list"), "Escape dismisses Setup options");

    const click = target => desktop.rpc("ui.click", { target });
    const send = s => s.elements.find(e => e.role === "button" && e.name === "Send");
    const changes = async name => {
      if (name) {
        await click("role:button:Library");
        const selected = await click("role:button:Open " + name);
        const id = selected.goofs.find(g => g.name === name).id;
        assert(selected.focus.goofId === id, "Studio immediately selects " + name);
        await waitUi(s => {
          assert(s.focus.goofId === id, "an older background reply cannot reopen the previous goof");
          return s.elements.some(e => e.key === "studio-options") &&
            (s.workspace === "Configure" || s.rehearsal?.goofId === id);
        }, name + " opens");
      }
      await click("key:studio-options");
      await click("role:button:Ask for a change");
      return waitUi(s => s.screen === "Workbench" && send(s), "change request opens");
    };
    // The creation script has no further answers, so a submitted revision fails before approval.
    const request = "Double the score for each message";
    await changes();
    await desktop.rpc("ui.setInput", { key: "studio.change", value: request });
    await click("role:button:Send");
    await waitUi(s => s.creation.some(j => j.mode === "revise" && j.stage === "failed") &&
      !s.pending.includes("creation-revise:" + GOOF_ID), "failed revision");
    await click("role:button:History");
    await click("role:button:Edit request and retry");
    const other = await changes("Tomato Throw");
    assert(send(other).disabled, "the unsent retry does not fill a different goof's request");
    await desktop.rpc("ui.setInput", { key: "studio.change", value: "Throw green tomatoes" });
    await changes(GOOF_NAME);
    await click("role:button:Send");
    const retried = await waitUi(s => s.creation.filter(j => j.mode === "revise").length === 2, "retry submitted");
    assert(retried.creation.filter(j => j.mode === "revise").every(j => j.goofId === GOOF_ID && j.description === request),
      "the retry sends only the score counter's request");
    assert(!send(await changes("Tomato Throw")).disabled, "sending the retry preserves the other goof's draft");

    await desktop.rpc("ui.key", { key: "cmd+k" });
    await desktop.rpc("ui.setInput", { key: "palette", value: "Quit Goofs Factory" });
    await waitUi(snap => snap.paletteLabel === "Quit Goofs Factory", "the palette exposes explicit Quit");
    const quit = await desktop.rpc("ui.key", { key: "Enter" });
    assertEqual(quit.shell, "Quit", "explicit Quit requests process shutdown");
  } finally {
    await desktop.close();
  }
}

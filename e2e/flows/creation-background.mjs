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
    assert(initial.screen === "Dashboard", "the headless Rune UI starts on the Dashboard");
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

    await desktop.rpc("ui.click", { target: "Workbench" });
    const empty = await waitUi(s => s.screen === "Workbench" &&
      s.texts.includes("Describe your idea on the Dashboard, then review and approve it here."), "empty Workbench with a saved session");
    assert(!empty.texts.includes("Planning") && !empty.texts.includes("RECENT WORK") &&
      !empty.elements.some(e => e.name === "Open session: Planning"), "a saved agent session creates no Workbench entry");
    await desktop.rpc("ui.click", { target: "New goof" });
    await waitUi(s => s.screen === "Dashboard", "New goof remains available with saved sessions");

    await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: PROMPT });
    await desktop.rpc("ui.click", { target: "Send idea" });
    const review = await waitUi(
      (snap) => snap.screen === "Workbench" &&
        (snap.creation || []).some((row) => row.mode === "create" && row.stage === "awaiting_contract"),
      "the creation contract waits for approval"
    );
    const jobId = review.creation.find((row) => row.mode === "create").id;
    assert(review.texts.includes("Check what your goof will do") && review.texts.includes("Approve & build"),
      "the Workbench waits for the streamer to approve the contract");
    assertEqual(await installed(), null, "no goof is installed before the contract is approved");
    const beforeApprove = await eventKinds(jobId);
    assert(!beforeApprove.includes("contract_approved") && !beforeApprove.includes("build_started"),
      "no build starts before approval");

    await desktop.rpc("ui.click", { target: "Approve & build" });
    const building = await waitUi((snap) => jobRow(snap, jobId)?.stage === "building", "the approved build is in flight");
    assert(building.screen === "Workbench" && !building.elements.some((row) => row.name === "Approve & build"),
      "approving removes the approval action while the build runs");
    assert(building.texts.includes("RECENT WORK") && !building.texts.includes("Planning") &&
      !building.texts.includes("AGENT SESSIONS") && !building.texts.includes("TRANSCRIPT"),
      "the in-flight job stays visible without agent sessions or transcripts");
    await expectRpcError(desktop.rpc("creation.approve", { jobId }), "invalid_state");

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
    assert(reopenedLibrary.texts.includes("v" + goof.version), "the Library card shows the installed version");
    await desktop.rpc("ui.click", { target: "Open " + GOOF_NAME });
    const studio = await waitUi((snap) => snap.screen === "Goof Studio" && snap.focus.goofId === GOOF_ID,
      "reopening Studio for the same goof");
    const opened = studio.goofs.find(row => row.id === studio.focus.goofId);
    assert(studio.texts.includes(GOOF_NAME) && opened.version === goof.version,
      "Studio opens the installed goof version");
    if (studio.texts.includes("Configure")) await desktop.rpc("ui.click", { target: "role:button:Configure" });
    await waitUi(snap => snap.texts.includes("Ask for a change"), "the reopened Studio offers changes in Configure");

    await desktop.rpc("ui.key", { key: "cmd+k" });
    await desktop.rpc("ui.setInput", { key: "palette", value: "Quit Goofs Factory" });
    await waitUi(snap => snap.paletteLabel === "Quit Goofs Factory", "the palette exposes explicit Quit");
    const quit = await desktop.rpc("ui.key", { key: "Enter" });
    assertEqual(quit.shell, "Quit", "explicit Quit requests process shutdown");
  } finally {
    await desktop.close();
  }
}

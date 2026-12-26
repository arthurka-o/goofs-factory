import { join } from "node:path";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, tempDir, waitFor } from "../lib/util.mjs";
import { scoreBuildScripts } from "./creation-flow.mjs";

async function checkRecovery(viewerOverlay) {
  const profile = tempDir("goofs-e2e-preview-recovery-");
  const view = viewerOverlay ? "export default function View() { return <div>Score</div>; }" : null;
  const env = scoreBuildScripts(profile, 0, view);
  let desktop = await startDesktop({ profile, env: { ...env, GOOFS_CHROMIUM: join(profile, "missing") } });
  try {
    const click = target => desktop.rpc("ui.click", { target });
    const screen = text => waitFor(async () => {
      const snap = await desktop.rpc("ui.snapshot", { waitMs: 100 });
      return snap.texts.includes(text) ? snap : null;
    }, { label: text, timeout: 30000 });

    await desktop.rpc("ui.start");
    await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: "chats raise the score" });
    await click("Send idea");
    const review = await screen("Approve & build");
    const jobId = review.creation.find(row => row.stage === "awaiting_contract").id;
    const job = () => desktop.rpc("creation.get", { jobId });
    const events = async () => (await desktop.rpc("creation.events", { jobId })).events;
    await click("Approve & build");
    const paused = await screen("Resume build");
    assert(paused.texts.some(text => text.includes("Chromium")), "Workbench explains which browser to restore");
    const approved = await job();
    assert(approved.stage === "interrupted" && approved.error.tag === "preview_unavailable" &&
      approved.contract.approvedAt && approved.contract.viewerOverlay === viewerOverlay,
      "missing browser pauses the approved plan, including checks for an invisible overlay");
    assert(!(await events()).some(e => e.kind === "build_started" ||
      (e.kind === "model_call" && e.payload.stage === "acceptance")), "no acceptance or builder spend while blocked");

    await desktop.close({ keepProfile: true });
    desktop = await startDesktop({ profile, env });
    await desktop.rpc("ui.start");
    await desktop.rpc("ui.resize", { width: 1280, height: 800 });
    await click("Workbench");
    await screen("Resume build");
    await click("Resume build");
    const done = await waitFor(async () => {
      const current = await job();
      return current.stage === "done" ? current : null;
    }, { label: "resumed build delivers", timeout: 60000 });
    assert(done.contract.approvedAt === approved.contract.approvedAt && !done.error &&
      (await events()).filter(e => e.kind === "build_started").length === 1,
      "one build delivers the same approval after the browser is restored");
    const { report } = await desktop.rpc("goofs.validate", { goofId: done.result.goofId });
    const frames = report.preview?.states;
    assert(report.preview?.ok && frames.length && frames.every(frame =>
      viewerOverlay ? frame.overlay.visiblePixels > 0 : frame.overlay.visiblePixels === 0),
      "real browser frames match the approved visibility");
  } finally {
    await desktop.close();
  }
}

export default async function run() {
  await checkRecovery(true);
  await checkRecovery(false);
}

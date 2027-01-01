import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { waitFor } from "../../../e2e/lib/util.mjs";
import { checkFailedBuild, failedScripts } from "../../../e2e/flows/creation-flow.mjs";
import { checkManualReview } from "../../../e2e/flows/rune-ui.mjs";
import * as fixture from "../scenarios/qa/phrase-revision.mjs";
import { exerciseStudio, studioChecks } from "./studio.mjs";
import { exerciseRuntime, runtimeChecks } from "./runtime.mjs";

const invalid = {
  creation: {
    interpret: [{ outcome: "contract", name: "Control guard", reason: "",
      items: [{ text: "Setting the game phrase updates the label.", outward: false }] }],
    acceptance: Array(2).fill({ source: `export const scenarios = [
      { id: "item-1", steps: [{ event: {type:"control", id:"unknownLegacyId", value:"go"},
        expect: [{path:"label", equals:"go"}] }] }
    ];` }),
  },
  agent: [{ error: { tag: "unexpected_builder" } }],
};

async function invalidControl(desktop) {
  const { id } = await desktop.rpc("creation.start", { description: "Test a control" });
  const wait = stage => waitFor(async () => {
    const job = await desktop.rpc("creation.get", { jobId: id });
    return job.stage === stage || job.stage === "failed" ? job : null;
  }, { label: stage, timeout: 10000 });
  if ((await wait("awaiting_contract")).stage !== "awaiting_contract") return false;
  await desktop.rpc("creation.approve", { jobId: id });
  const job = await wait("failed");
  const { events } = await desktop.rpc("creation.events", { jobId: id });
  return job.error?.tag === "acceptance_invalid" && job.error.message.includes("control id") &&
    events.filter(e => e.kind === "acceptance_rejected").length === 2 &&
    !events.some(e => e.kind === "build_started") && !job.result?.sessionId;
}

async function evidence(desktop, jobId, { check, out, report }) {
  const job = await desktop.rpc("creation.get", { jobId });
  const db = new DatabaseSync(join(desktop.profile, "goofs.db"), { readOnly: true });
  let candidate;
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("goof.candidate." + job.result.candidateId);
    candidate = JSON.parse(row.value).report;
  } finally { db.close(); }
  report.digest = job.contract.acceptanceDigest;
  const items = job.contract.items.filter(item => item.status === "active");
  const passed = candidate.tests.filter(test => test.status === "passed");
  check("delivery.coverage", items.length > 0 && items.every(item => passed.some(t => t.id === item.id)),
    items.length, passed.length);
  const simulation = await desktop.rpc("runner.scenario", { goofId: job.result.goofId });
  const calls = simulation.results.flatMap(result => result.calls);
  check("simulation.deadline", simulation.ok && calls.length === 1 && calls[0].binding === "obs.stream.stop" &&
    calls[0].at_ms === 10400, 10400, calls[0]?.at_ms);
  const frames = candidate.preview?.states ?? [];
  const clean = frames.every(f => f.overlay?.totalPixels > 0 && !f.overlay.debugUi && !f.errors.length);
  const links = frames.flatMap(frame => (frame.steps ?? []).filter(link => link.scenario === "item-1")
    .map(link => [link.step, { frame, link }]));
  const steps = new Map(links);
  const at = step => steps.get(step)?.frame;
  const reading = step => at(step)?.panel?.find(r => r.path === "state.remaining");
  report.omittedSteps = candidate.preview?.omittedSteps;
  check("overlay.idle", clean && frames[0]?.label === "initial" && frames[0].overlay.visiblePixels === 0 &&
    at(4)?.overlay.visiblePixels === 0, 0, frames[0]?.overlay?.visiblePixels);
  const countdown = [7, 8, 9, 10, 11].map(at);
  const linked = [7, 8, 9, 10, 11, 12].every((step, index) => {
    const link = steps.get(step)?.link;
    const time = index === 5 ? 10399 : 5400 + index * 1000;
    return link?.atMs === time && link.input === (step === 7 ? "chat" : "clock") &&
      reading(step)?.resolved && reading(step).viewerMatch === true;
  });
  const end = steps.get(13)?.link;
  check("overlay.linked", linked && at(11) === at(12) && links.length === steps.size &&
    steps.size + report.omittedSteps === 18 && report.omittedSteps === Number(!at(16)) &&
    steps.get(4)?.link.input === "control.set_live_mode" && end?.atMs === 10400 && end.calls === 1 &&
    reading(13)?.resolved && reading(13).viewerMatch === false);
  const distinct = new Set(countdown.filter(f => f?.overlay.visiblePixels > 0).map(f => f.screenshot)).size;
  check("overlay.celebration", distinct === 5, 5, distinct);
  check("overlay.cleared", at(13)?.overlay.visiblePixels === 0);
  report.frames = frames.map((frame, i) => {
    const file = `overlay-${i}.png`;
    if (!frame.screenshot?.startsWith("data:image/png;base64,")) throw new Error("missing PNG");
    const png = Buffer.from(frame.screenshot.split(",")[1], "base64");
    if (png.toString("ascii", 1, 4) !== "PNG") throw new Error("invalid PNG");
    writeFileSync(join(out, file), png, { flag: "wx", mode: 0o600 });
    return {
      file, checkpoint: frame.label, visiblePixels: frame.overlay.visiblePixels, source: "verifier",
      steps: frame.steps ?? [], panel: frame.panel ?? [],
    };
  });
}

export const phraseRevision = {
  id: "phrase-revision",
  inputs: { fixture, invalid, failedScripts },
  required: [...studioChecks, "delivery.coverage", "simulation.deadline", "overlay.idle", "overlay.celebration",
    "overlay.cleared", "overlay.linked", ...runtimeChecks, "obs.one_shot", "invalid.control", "failed.review", "failed.restart", "manual.review"],
  async run(context) {
    const { session, check, report } = context;
    await session("studio", fixture, async desktop => {
      const target = await exerciseStudio({ desktop, check, basePrompt: fixture.basePrompt, revisionPrompt: fixture.revisionPrompt });
      await evidence(desktop, target.jobId, context);
      await exerciseRuntime({ desktop, check, ...target });
      const { attempts, stops } = await desktop.rpc("qa.obsStats", {});
      report.effects.fakeStops = stops;
      report.effects.fakeAttempts = attempts;
      check("obs.one_shot", attempts === 1 && stops === 1, 1, attempts);
    });
    await session("invalid", invalid, async desktop => check("invalid.control", await invalidControl(desktop)));
    await session("failed", failedScripts, async (desktop, restart) => {
      const failed = await checkFailedBuild(desktop);
      check("failed.review", failed.stage === "failed" && failed.error.tag === "stuck", "stuck", failed.error.tag);
      const reopened = await restart();
      const candidateId = failed.result.candidateId;
      const listed = await reopened.rpc("goofs.candidates", {});
      const code = await reopened.rpc("goofs.accept", { candidateId, skipPreview: true }).then(() => null, e => e.code);
      check("failed.restart", code === "creation_managed" && !listed.some(c => c.id === candidateId),
        "creation_managed", code);
    });
    await session("manual", invalid, async desktop => {
      await desktop.rpc("ui.start");
      const gallery = await checkManualReview(desktop);
      check("manual.review", gallery.elements.some(e => e.role === "button" && e.name === "Accept"));
    });
  },
};

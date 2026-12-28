import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sha256Hex, waitFor } from "../../../e2e/lib/util.mjs";

export const studioChecks = [
  "base.contract", "base.delivered", "base.nonvisual", "instance.started", "seed.legacy",
  "studio.opened", "revision.contract", "revision.delivered", "alignment.event",
  "alignment.no-rejection", "verifier.parity", "verifier.digest", "verifier.version",
  "review.single", "overlay.old-until-start",
];

function seedLegacy(profile, base, testPath) {
  const source = readFileSync(testPath, "utf8");
  const legacy = source.replace('"set_game_phrase"', '"setGamePhrase"');
  if (legacy === source || sha256Hex(source) !== base.contract.acceptanceDigest) return false;
  const db = new DatabaseSync(join(profile, "goofs.db"));
  try {
    const hash = sha256Hex(legacy);
    const { changes } = db.prepare(`UPDATE goof_contracts
      SET contract_json = json_set(contract_json, '$.acceptanceSource', ?, '$.acceptanceDigest', ?),
          acceptance_source = ?, acceptance_digest = ?
      WHERE goof_id = ? AND version = ? AND revision = ? AND acceptance_digest = ?`)
      .run(legacy, hash, legacy, hash, base.result.goofId, base.result.version, base.contract.revision, base.contract.acceptanceDigest);
    if (changes !== 1) return false;
    writeFileSync(testPath, legacy);
    return true;
  } finally { db.close(); }
}

export async function exerciseStudio({ desktop, basePrompt, revisionPrompt, check }) {
  const rpc = (method, params = {}) => desktop.rpc(method, params);
  const click = target => rpc("ui.click", { target });
  const screen = (label, predicate) => waitFor(async () => {
    const snapshot = await rpc("ui.snapshot", { waitMs: 100 });
    return predicate(snapshot) ? snapshot : null;
  }, { label, timeout: 15000 });
  const submit = async (mode, key, value, button, target) => {
    const before = await rpc("ui.snapshot");
    const existing = new Set(before.creation.map(row => row.id));
    await rpc("ui.setInput", { key, value });
    await click("role:button:" + button);
    const matches = job => !existing.has(job.id) && job.mode === mode && (!target || job.goofId === target);
    const snap = await screen(mode, s => s.creation.some(j => matches(j) && j.stage !== "interpreting"));
    const row = snap.creation.find(matches);
    const approve = mode === "create" ? "Approve & build" : "Approve change";
    check(mode === "create" ? "base.contract" : "revision.contract",
      row.stage === "awaiting_contract" && snap.screen === "Workbench" && snap.texts.includes("Review the plan") &&
      snap.elements.some(e => e.key === "creation-approve:" + row.id && e.name === approve && !e.disabled),
      "awaiting_contract", row.stage);
    return row.id;
  };
  const approve = async (id, checkpoint) => {
    await click("key:creation-approve:" + id);
    const job = await waitFor(async () => {
      const current = await rpc("creation.get", { jobId: id });
      return ["done", "answered", "failed", "blocked", "cancelled", "interrupted"].includes(current.stage) ? current : null;
    }, { timeout: 60000, interval: 100, label: checkpoint });
    check(checkpoint, job.stage === "done", "done", job.error?.tag ?? job.stage);
    return job;
  };

  await rpc("ui.start");
  await screen("Home", s => s.screen === "Dashboard" && s.elements.some(e => e.key === "dashboard.prompt"));
  const baseId = await submit("create", "dashboard.prompt", basePrompt, "Send idea");
  const base = await approve(baseId, "base.delivered");
  const { goofId } = base.result;
  const installed = async () => (await rpc("goofs.list")).goofs.find(row => row.id === goofId);
  const original = await installed();
  check("base.nonvisual", base.contract.viewerOverlay === false && base.result.verification.ok && !!original?.treeSha256);
  const instanceId = "qa-a";
  await rpc("instances.create", { goofId, id: instanceId, name: "QA A" });
  const started = await rpc("instances.start", { instanceId });
  check("instance.started", started.status === "running", "running", started.status);
  const viewPath = join(desktop.profile, "instances", instanceId, "view.js");
  const oldView = readFileSync(viewPath);
  const path = join(desktop.profile, "workspace", "goofs", goofId, "logic.test.ts");
  await screen("base ready", s => s.creation.some(j => j.id === baseId && j.stage === "done") &&
    s.instances.some(i => i.id === instanceId && i.status === "running") && s.texts.includes("Your goof is ready"));
  await click("role:button:Open goof");
  await screen("Studio", s => s.screen === "Goof Studio" && s.focus.goofId === goofId &&
    s.workspace === "Live" && s.elements.some(e => e.key === "configure"));
  check("seed.legacy", seedLegacy(desktop.profile, base, path));
  await click("key:configure");
  await screen("Configure", s => s.elements.some(e => e.key === "studio-options" && e.name === "Setup options"));
  await click("key:studio-options");
  const studio = await screen("Setup options", s => s.elements.some(e => e.role === "button" && e.name === "Ask for a change"));
  check("studio.opened", studio.texts.includes("Ask for a change") && !studio.texts.includes("Review the change"));
  await click("role:button:Ask for a change");
  await screen("revision workspace", s => s.screen === "Workbench" && s.texts.includes("Back to Studio"));
  const jobId = await submit("revise", "studio.change", revisionPrompt, "Send", goofId);
  const revision = await approve(jobId, "revision.delivered");
  const ready = await screen("revision ready", s => s.creation.some(j => j.id === jobId && j.stage === "done") && s.texts.includes("The new version is ready"));
  const { events } = await rpc("creation.events", { jobId });
  const ofKind = kind => events.filter(event => event.kind === kind);
  const alignment = ofKind("acceptance_controls_aligned");
  check("alignment.event", alignment.length === 1 && alignment[0].payload.events === 1, 1, alignment[0]?.payload.events);
  check("alignment.no-rejection", !ofKind("acceptance_rejected").length && !ofKind("verifier_failed").length);
  const verification = revision.result.verification;
  check("verifier.parity", verification.ok && verification.testsOk && verification.checksOk && !verification.failures.length);
  const source = readFileSync(path, "utf8");
  check("verifier.digest", verification.digestMatches && sha256Hex(source) === revision.contract.acceptanceDigest &&
    source.includes('"set_game_phrase"') && !source.includes('"setGamePhrase"') && source.includes("Keep setGamePhrase as text"));
  const current = await installed();
  const deliveries = ofKind("delivered");
  check("verifier.version", revision.contract.revision === base.contract.revision + 1 &&
    revision.contract.viewerOverlay === true && current.version === revision.result.version &&
    deliveries.length === 1 && current.treeSha256 === deliveries[0].payload.treeSha256 && current.treeSha256 !== original.treeSha256);
  const listed = await rpc("goofs.candidates", { goofId });
  check("review.single", ofKind("contract_approved").length === 1 && !listed.some(c => c.status === "ready") &&
    !ready.texts.some(t => ["Review the change", "Approve change", "Approve & build", "Accept"].includes(t)));
  check("overlay.old-until-start", (await rpc("instances.get", { instanceId })).status === "running" &&
    oldView.equals(readFileSync(viewPath)));
  return { goofId, instanceId, jobId };
}

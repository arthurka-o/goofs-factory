// QA case: a stuck revision reconstructs from its pinned base; a changed base blocks first.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { executeCase } from "../../scripts/debug/qa/run.mjs";
import * as phrase from "../../scripts/debug/scenarios/qa/phrase-revision.mjs";
import { repoRoot } from "../lib/desktop.mjs";
import { assert, waitFor } from "../lib/util.mjs";

function reportOf(result) {
  try { return JSON.parse(result?.stdout ?? ""); } catch { return null; }
}

function state(report, result) {
  const checks = Array.isArray(report?.checks) ? report.checks.length : "no-checks";
  return (report?.firstIssue ?? report?.reasons?.[0] ?? report?.status ?? "no-report") + ":" + checks + ":" + (result?.status ?? "no-exit");
}

export async function checkRevisionHistory({ runDebug, removeEvidence }) {
  const agent = structuredClone(phrase.agent);
  agent[1].tool_calls[0].content = "export const broken = ;";
  agent.push({ tool_calls: [agent[1].tool_calls[1]] });
  const required = ["base.created", "revision.failed", "inspect.base", "inspect.revision", "reconstruct.revision", "reconstruct.base", "base.changed"];
  const { report, exitCode } = await executeCase({
    id: "qa-revision", inputs: {}, required,
    run: ({ session, check }) => session("revision", { creation: phrase.creation, agent }, async (desktop) => {
      const build = async (method, params) => {
        const job = await desktop.rpc(method, params);
        const get = () => desktop.rpc("creation.get", { jobId: job.id });
        await waitFor(async () => (await get()).stage === "awaiting_contract", { timeout: 15000, label: method });
        await desktop.rpc("creation.approve", { jobId: job.id });
        return waitFor(async () => {
          const current = await get();
          return ["done", "failed"].includes(current.stage) ? current : null;
        }, { timeout: 35000, label: method + " result" });
      };
      const cli = (args) => { const result = runDebug(args); return { result, report: reportOf(result) }; };
      const inspect = (job, id) => {
        const { result, report: inspected } = cli(["qa", "inspect", "--job", job.id, "--profile", desktop.profile]);
        check(id, result.status === 0 && inspected?.status === "pass" && inspected.jobId === job.id && inspected.reasons?.length === 0, "inspect pass", state(inspected, result));
      };
      const reconstruct = (job, id, concerns = () => true) => {
        const { result, report: made } = cli(["qa", "run", "--job", job.id, "--mode", "reconstructed", "--profile", desktop.profile]);
        try {
          check(id, result.status === 0 && made?.mode === "reconstructed" && made.status === "pass" &&
            made.firstIssue === null && made.substitutions?.length > 0 && concerns(made), "reconstructed pass", state(made, result));
        } finally { if (made?.runId) removeEvidence(made); }
      };

      const base = await build("creation.start", { description: phrase.basePrompt });
      const revision = await build("creation.revise", { goofId: base.result.goofId, message: phrase.revisionPrompt });
      await desktop.close();
      check("base.created", base.stage === "done", "done", base.stage);
      // The broken view fails verification twice, so the revision ends stuck.
      check("revision.failed", revision.stage === "failed" && revision.error?.tag === "stuck", "failed/stuck", revision.stage + "/" + (revision.error?.tag ?? "none"));
      inspect(base, "inspect.base");
      inspect(revision, "inspect.revision");
      reconstruct(revision, "reconstruct.revision");
      // A successful create proves delivery and a running instance, not just a candidate.
      reconstruct(base, "reconstruct.base", (made) => ["repro.delivery", "repro.running"].every((id) => (made.checks ?? []).some((entry) => entry.id === id && entry.status === "pass")));

      const logic = join(desktop.profile, "workspace", "goofs", base.result.goofId, "logic.ts");
      if (existsSync(logic)) writeFileSync(logic, readFileSync(logic, "utf8") + "\n// qa changed base\n");
      const { result: blockedResult, report: blocked } = cli(["qa", "run", "--job", revision.id, "--mode", "reconstructed", "--profile", desktop.profile]);
      try {
        check("base.changed", blockedResult?.status === 2 && blocked?.status === "blocked" && blocked.firstIssue === "base_changed" &&
          blocked.reasons?.includes("base_changed") && blocked.checks?.length === 0, "blocked before checks", state(blocked, blockedResult));
      } finally { if (blocked?.runId) removeEvidence(blocked); }
    }),
  });
  try {
    assert(exitCode === 0 && report.status === "pass", "qa revision history failed at " + report.firstIssue + " " +
      (report.checks ?? []).filter((entry) => entry.status !== "pass").map((entry) => entry.id + "=" + entry.status + "(" + (entry.actual ?? "") + ")").join(","));
  } finally { if (report.runId) removeEvidence(report); }
}

function localRunDebug(args, options = {}) {
  return spawnSync(process.execPath, [join(repoRoot, "scripts", "debug.mjs"), ...args], {
    cwd: repoRoot, encoding: "utf8", timeout: options.timeout ?? 600000,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    maxBuffer: 10 * 1024 * 1024,
  });
}

function localRemoveEvidence(report) {
  assert(/^goofs-qa-[a-zA-Z0-9]{6}$/.test(report.runId), "the QA run owns its output directory");
  const root = existsSync("/tmp/opencode") ? "/tmp/opencode" : "/tmp";
  const dir = join(root, report.runId);
  assert(report.evidenceDir === dir, "only clean up this QA run");
  rmSync(dir, { recursive: true, force: true });
}

export default async function run() {
  await checkRevisionHistory({ runDebug: localRunDebug, removeEvidence: localRemoveEvidence });
}

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ensureDesktopBuilt, repoRoot, startDesktop } from "../../../e2e/lib/desktop.mjs";
import { sha256Hex } from "../../../e2e/lib/util.mjs";

const scratch = existsSync("/tmp/opencode") ? "/tmp/opencode" : "/tmp";
const statuses = ["pass", "fail", "blocked", "safety"];
const fail = (reason, exitCode = 2) => Object.assign(new Error(reason), { reason, exitCode });

export function revision() {
  const git = (...args) => spawnSync("git", args, { cwd: repoRoot, encoding: "utf8", timeout: 5000 });
  const head = git("rev-parse", "HEAD");
  const diff = git("diff", "HEAD", "--");
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
  if (untracked.status !== 0 || untracked.stdout) return head.status === 0 ? head.stdout.trim() + "+untracked" : null;
  return head.status === 0 && diff.status === 0
    ? head.stdout.trim() + (diff.stdout ? "+" + sha256Hex(diff.stdout).slice(0, 12) : "") : null;
}

function safeValue(value) {
  if (typeof value === "boolean" || Number.isFinite(value)) return value;
  if (typeof value === "string" && /^[a-zA-Z0-9 _.,:-]{1,90}$/.test(value)) return value;
  return null;
}

export function isolatedBinary() {
  if (process.platform !== "linux" || !existsSync("/usr/bin/bwrap")) throw fail("isolation_unavailable");
  if (process.env.GOOFS_DESKTOP_BIN) throw fail("binary_override", 3);
  return ensureDesktopBuilt();
}

export async function isolatedSession(scripts, run, signal) {
  signal.throwIfAborted();
  const bin = isolatedBinary();
  const profile = mkdtempSync(join(scratch, "goofs-qa-profile-"));
  let desktop, isolation;
  try {
    const env = {};
    for (const key of ["creation", "agent"]) {
      const value = scripts[key];
      if (!value || !Object.keys(value).length) throw fail("missing_script");
      const path = join(profile, key + ".json");
      const body = JSON.stringify(value);
      writeFileSync(path, body, { flag: "wx", mode: 0o600 });
      if (readFileSync(path, "utf8") !== body) throw fail("script_mismatch", 3);
      env["GOOFS_TEST_" + key.toUpperCase() + "_SCRIPT"] = path;
    }
    const launch = async () => {
      await desktop?.close();
      desktop = await startDesktop({ bin, isolated: true, profile, env, signal, previous: desktop });
      isolation = await desktop.rpc("qa.isolation", {});
      if (!isolation.loopbackOnly || !isolation.scripted || !isolation.clean) throw fail("unsafe_environment", 3);
      const stats = await desktop.rpc("qa.obsStats", {});
      if (stats.attempts !== 0 || stats.stops !== 0) throw fail("unsafe_backend", 3);
      return desktop;
    };
    const result = await run(await launch(), launch, isolation);
    signal.throwIfAborted();
    return result;
  } finally {
    try { await desktop?.close(); }
    finally { rmSync(profile, { recursive: true, force: true }); }
  }
}

export async function executeCase(spec) {
  const started = Date.now();
  const out = mkdtempSync(join(scratch, "goofs-qa-"));
  const report = {
    schemaVersion: 1, runId: basename(out), caseId: spec.id, mode: "scripted",
    ...(spec.mode === "reconstructed" && {
      mode: spec.mode, jobId: spec.jobId, substitutions: spec.substitutions,
    }),
    sourceRevision: revision(), inputHash: sha256Hex(JSON.stringify(spec.inputs)),
    status: "running", firstIssue: null, nextAction: null, checks: [],
    effects: { externalAccess: "not_started", externalAttempts: null, fakeStops: null },
    usage: null, visualReview: "not_run", evidenceDir: out, clock: ["simulated", "host"],
  };
  function save() {
    report.durationMs = Date.now() - started;
    writeFileSync(join(out, "result.tmp"), JSON.stringify(report, null, 2), { mode: 0o600 });
    renameSync(join(out, "result.tmp"), join(out, "result.json"));
  }
  const required = new Set(spec.required);
  const controller = new AbortController();
  const interrupt = () => controller.abort(fail("interrupted"));
  const deadline = setTimeout(() => controller.abort(fail("deadline")), 180_000);
  const { signal } = controller;
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  let exitCode = 2;
  let phase = "preflight";
  function check(id, ok, expected = true, actual = ok) {
    signal.throwIfAborted();
    if (!required.delete(id)) throw fail("unexpected_checkpoint");
    report.checks.push({ id, required: true, status: ok === true ? "pass" : "fail",
      expected: safeValue(expected), actual: safeValue(actual), evidence: [] });
    save();
    if (ok !== true) throw fail(id, 1);
  }
  try {
    save();
    if (!required.size || required.size !== spec.required.length) throw fail("invalid_checkpoints");
    report.binaryHash = sha256Hex(readFileSync(isolatedBinary()));
    const session = (label, scripts, run) => {
      phase = label;
      return isolatedSession(scripts, (desktop, launch, isolation) => {
        report.isolation = isolation;
        report.effects.externalAccess = "blocked_by_network_namespace";
        return run(desktop, launch);
      }, signal);
    };
    await spec.run({ session, check, report, out });
    signal.throwIfAborted();
    if (required.size) throw fail("missing_checkpoint");
    exitCode = 0;
  } catch (error) {
    const issue = signal.reason ?? error;
    const assertion = issue.message?.startsWith("assertion failed:");
    exitCode = issue.exitCode ?? (assertion ? 1 : 2);
    report.firstIssue = issue.reason ?? (assertion ? phase + ".assertion" : phase + ".unavailable");
    report.nextAction = exitCode === 3 ? "check_isolation" : exitCode === 1 ? "inspect_assertion" : "check_prerequisites";
    report.phase = phase;
    report.errorCode = safeValue(issue.code);
    report.lastCompleted = report.checks.findLast(c => c.status === "pass")?.id ?? null;
    for (const id of required) report.checks.push({ id, required: true, status: "not_run", reason: report.firstIssue });
  } finally {
    clearTimeout(deadline);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
  report.status = statuses[exitCode];
  save();
  return { report, exitCode };
}

export async function runQa(args) {
  const [action, flag, id, ...options] = args;
  if (flag === "--job" && id && !id.startsWith("--")) {
    const reconstructing = action === "run" && options[0] === "--mode" && options[1] === "reconstructed";
    const tail = reconstructing ? options.slice(2) : options;
    const profile = tail.length === 2 && tail[0] === "--profile" && tail[1] && !tail[1].startsWith("--");
    if ((action === "inspect" || reconstructing) && (!tail.length || profile)) {
      const { defaultProfileDir } = await import("../desktop.mjs");
      const { inspectJob } = await import("./inspect.mjs");
      const inspection = inspectJob(profile ? tail[1] : defaultProfileDir(), id);
      const { report, exitCode } = inspection;
      if (!reconstructing) return { report, exitCode };
      if (exitCode) return { exitCode, report: {
        ...report, mode: "reconstructed", firstIssue: report.reasons[0], checks: [],
      } };
      try {
        const { reconstruct } = await import("./reconstruct.mjs");
        return await reconstruct(inspection, executeCase);
      } catch {
        return { exitCode: 2, report: { status: "blocked", mode: "reconstructed",
          jobId: report.jobId, firstIssue: "reconstruction_unavailable", checks: [] } };
      }
    }
  }
  // A fixed case registry keeps paths, profiles, arbitrary RPCs and provider switches out of the input language.
  if (args.length !== 3 || args[0] !== "run" || args[1] !== "--case" || args[2] !== "phrase-revision") {
    const unsafe = args.some(a => /^--(live|managed|allow-network|real-model|profile|send-chat|base-url)(=|$)/.test(a));
    return { exitCode: unsafe ? 3 : 2, report: { schemaVersion: 1, status: unsafe ? "safety" : "blocked",
      firstIssue: unsafe ? "offline_only" : "invalid_request", nextAction: "use_qa_run_case_phrase_revision", checks: [] } };
  }
  const { phraseRevision } = await import("./phrase.mjs");
  return executeCase(phraseRevision);
}

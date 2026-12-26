import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { linkProfileResources, startDesktop } from "../lib/desktop.mjs";
import { assert, tempDir, waitFor } from "../lib/util.mjs";
import { scoreBuildScripts, writeScripts } from "./creation-flow.mjs";

function checkerSwitch(profile) {
  linkProfileResources(profile);
  const runtime = join(profile, "resources/verifier");
  const working = join(profile, "working");
  const gate = join(profile, "pause-checker");
  let attempt = 0;
  return {
    program: join(runtime, "electron"),
    env: { TMPDIR: profile, TMP: profile, TEMP: profile, GOOFS_TEST_CHECKER_BARRIER: gate },
    hold() {
      writeFileSync(gate, "");
    },
    async pauseAt(stage, job, text = "") {
      return waitFor(async () => {
        const dir = scratch(profile).map(name => join(profile, name)).find(path =>
          existsSync(join(path, "preview.html")) && !existsSync(join(path, "proceed")));
        if (!dir) return false;
        const html = readFileSync(join(dir, "preview.html"), "utf8");
        if (!html.endsWith("</html>")) return false;
        if ((await job()).stage === stage && html.includes(text)) return dir;
        writeFileSync(join(dir, "proceed"), "");
        return false;
      }, { timeout: 60000, label: `before the ${stage} checker launches` });
    },
    async breakAt(stage, job, script) {
      await this.pauseAt(stage, job);
      this.hide();
      if (script) writeFileSync(this.program, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
      unlinkSync(gate);
    },
    async failComparison(job) {
      const dir = await this.pauseAt("building", job, "Installed score");
      // Only the installed view hangs. The control and the replacement can still render.
      writeFileSync(join(dir, "preview.html"), "<script>for (;;) {}</script>");
      unlinkSync(gate);
    },
    hide() {
      renameSync(runtime, working);
      mkdirSync(join(runtime, "resources/app"), { recursive: true });
      for (const file of ["icudtl.dat", "resources/app/package.json", "resources/app/verifier.cjs"]) {
        writeFileSync(join(runtime, file), "fixture");
      }
    },
    restore() {
      renameSync(runtime, join(profile, `broken-${++attempt}`));
      renameSync(working, runtime);
    },
  };
}

function scratch(profile) {
  return readdirSync(profile).filter(name => name.startsWith("goofs-preview-"));
}

async function brokenCheckers(desktop, path, jobId, approvedAt) {
  const cases = [
    ["exits", "exit 127"],
    ["returns no output", "exit 0"],
    ["hangs", "exec 3>held; flock 3; sleep 90 & wait"],
  ];
  for (const [label, command] of cases) {
    writeFileSync(path, `#!/bin/sh\n${command}\n`, { mode: 0o700 });
    await desktop.rpc("creation.resume", { jobId });
    // The child inherits this lock even across PID namespaces and after its scratch file is unlinked.
    let fd;
    const lock = () => spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", fd] }).status;
    try {
      if (label === "hangs") {
        const file = await waitFor(() => {
          const path = join(desktop.profile, scratch(desktop.profile)[0] ?? "", "held");
          return existsSync(path) && path;
        }, { timeout: 5000, label: "checker subprocess started" });
        fd = openSync(file, "r");
        assert(lock() === 1, "sleeping checker holds the lock");
      }
      const job = await waitFor(async () => {
        const current = await desktop.rpc("creation.get", { jobId });
        return current.stage === "interrupted" ? current : null;
      }, { timeout: 18000, label: `checker ${label}` });
      assert(scratch(desktop.profile).length === 0, `cleanup after checker ${label}`);
      assert(job.error?.tag === "preview_unavailable" && job.contract.approvedAt === approvedAt,
        `the saved approval survives a checker that ${label}`);
      if (fd !== undefined) await waitFor(() => lock() === 0, { timeout: 2000, label: "checker subprocess stopped" });
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}

async function checkRecovery(viewerOverlay) {
  const profile = tempDir("goofs-e2e-preview-recovery-");
  const view = viewerOverlay ? "export default function View() { return <div>Installed score</div>; }" : null;
  const checker = checkerSwitch(profile);
  checker.hide();
  const env = {
    ...scoreBuildScripts(profile, 0, view), ...checker.env,
    GOOFS_CHROMIUM: join(profile, "missing"), GOOFS_BROWSER: join(profile, "missing"),
    PLAYWRIGHT_BROWSERS_PATH: join(profile, "missing"),
  };
  let desktop = await startDesktop({ profile, env });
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
    assert(paused.texts.includes("The overlay check couldn’t start") &&
      paused.texts.some(text => text.includes("Your plan is saved.")), "Workbench offers recovery without a browser install");
    const approved = await job();
    assert(approved.stage === "interrupted" && approved.error.tag === "preview_unavailable" &&
      approved.contract.approvedAt && approved.contract.viewerOverlay === viewerOverlay,
      "missing checker pauses the approved plan, including checks for an invisible overlay");
    if (viewerOverlay && process.platform === "linux") await brokenCheckers(desktop, checker.program, jobId, approved.contract.approvedAt);
    assert(!(await events()).some(e => e.kind === "build_started" ||
      (e.kind === "model_call" && e.payload.stage === "acceptance")), "no acceptance or builder spend while blocked");

    const reopen = async env => {
      await desktop.close({ keepProfile: true });
      desktop = await startDesktop({ profile, env });
      await desktop.rpc("ui.start");
      await desktop.rpc("ui.resize", { width: 1280, height: 800 });
      await click("Workbench");
    };
    checker.restore();
    await reopen(env);
    await screen("Resume build");
    if (!viewerOverlay) checker.hold();
    await click("Resume build");
    let submitted;
    if (!viewerOverlay) {
      await checker.breakAt("building", job);
      const frozen = await waitFor(async () => {
        const current = await job();
        return current.stage === "interrupted" ? current : null;
      }, { timeout: 30000, label: "checker missing after acceptance" });
      assert(frozen.result.interruptedStage === "building" && frozen.contract.acceptanceDigest &&
        !frozen.result.sessionId, "frozen tests survive without starting the builder");
      checker.restore();
      await reopen(env);
      await screen("Resume build");
      checker.hold();
      await click("Resume build");
      await checker.breakAt("verifying", job, process.platform === "linux" ? "exit 127" : null);
      submitted = await waitFor(async () => {
        const current = await job();
        return current.stage === "interrupted" ? current : null;
      }, { timeout: 30000, label: "interrupted during final verification" });
      assert(submitted.error.tag === "preview_unavailable" && submitted.result.interruptedStage === "verifying",
        "late failure keeps the finished candidate");
      checker.restore();
      await reopen(env);
      await screen("Resume build");
      await click("Resume build");
    }
    const done = await waitFor(async () => {
      const current = await job();
      return current.stage === "done" ? current : null;
    }, { label: "resumed build delivers", timeout: 60000 });
    const trace = await desktop.rpc("creation.trace", { jobId });
    assert(done.contract.approvedAt === approved.contract.approvedAt && !done.error &&
      trace.agentSteps.filter(step => step.kind === "model_call").length === 1 &&
      trace.events.filter(e => e.kind === "model_call" && e.payload.stage === "acceptance").length === 1,
      "one acceptance call and one build deliver the same approval after recovery");
    if (submitted) assert(done.result.sessionId === submitted.result.sessionId &&
      done.result.candidateId === submitted.result.candidateId, "verification resumes on the submitted work");
    const { report } = await desktop.rpc("goofs.validate", { goofId: done.result.goofId });
    const frames = report.preview?.states;
    assert(report.preview?.ok && frames.length && frames.every(frame =>
      viewerOverlay ? frame.overlay.visiblePixels > 0 : frame.overlay.visiblePixels === 0),
      "real browser frames match the approved visibility");
    if (viewerOverlay) {
      const installedTree = async () => (await desktop.rpc("goofs.list")).goofs
        .find(g => g.id === done.result.goofId).treeSha256;
      const originalTree = await installedTree();
      const { bytesBase64 } = await desktop.rpc("goofs.export", { goofId: done.result.goofId });
      const background = (color, hex) => writeScripts(profile, {
        interpret: [{ outcome: "delta", visualChange: { direction: `Give the score a ${color} background.`, redesign: false } }],
      }, [{ tool_calls: [
        { tool: "write_file", path: "view.tsx", content: view.replace("<div>", `<div style={{background:"${hex}",width:120}}>`) },
        { tool: "finish", summary: `${color} score`, caveats: [] },
      ] }]);
      const revision = background("green", "#00ff00");
      checker.hide();
      await reopen(revision);
      await screen("Open goof");
      await click("Open goof");
      await screen("Configure");
      await click("role:button:Configure");
      await screen("Ask for a change");
      await click("role:button:Ask for a change");
      await screen("Back to Studio");
      await desktop.rpc("ui.setInput", { key: "studio.change", value: "Make the score background green." });
      await click("Send");
      const change = await screen("Approve change");
      const revisionId = change.creation.find(row => row.mode === "revise" && row.stage === "awaiting_contract").id;
      await click("Approve change");
      const notice = await screen("Resume build");
      assert(notice.texts.includes("The overlay check couldn’t start"), "Studio explains the saved change");
      const get = () => desktop.rpc("creation.get", { jobId: revisionId });
      const saved = await get();
      assert(saved.stage === "interrupted" && saved.contract.approvedAt && !saved.result?.sessionId,
        "an unavailable checker leaves the approved revision unbuilt");
      assert(originalTree && await installedTree() === originalTree, "the current files are still installed");
      checker.restore();
      await reopen({ ...revision, ...checker.env });
      await screen("Resume build");
      checker.hold();
      await click("Resume build");
      await checker.failComparison(get);
      const stopped = await waitFor(async () => {
        const job = await get();
        return ["done", "failed", "interrupted"].includes(job.stage) && job;
      }, { timeout: 75000, label: "installed overlay check" });
      assert(stopped.stage === "interrupted" && stopped.error?.tag === "visual_baseline_failed" &&
        stopped.result.interruptedStage === "building" && !stopped.result.sessionId &&
        stopped.contract.approvedAt === saved.contract.approvedAt && await installedTree() === originalTree,
        `the original overlay must render before styling can start: ${stopped.stage}`);
      const pausedTrace = await desktop.rpc("creation.trace", { jobId: revisionId });
      assert(!pausedTrace.agentSteps.length && !pausedTrace.events.some(e =>
        ["build_started", "verification", "delivered"].includes(e.kind)), "no builder work before the comparison");
      const comparison = await screen("Couldn’t preview the current overlay");
      assert(comparison.texts.includes("Resume build") && comparison.texts.some(t => t.includes("Your goof is unchanged.")),
        "the installed goof is safe and the change can resume");
      const compiler = join(profile, "resources", "sidecar.mjs");
      const held = join(profile, "offline-sidecar.mjs");
      renameSync(compiler, held);
      try {
        await desktop.rpc("creation.resume", { jobId: revisionId });
        const retry = await waitFor(async () => {
          const current = await get();
          return ["done", "failed", "interrupted"].includes(current.stage) && current;
        }, { timeout: 30000, label: "compiler missing during comparison" });
        assert(retry.stage === "interrupted" && retry.error?.tag === "visual_baseline_failed" &&
          !retry.result.sessionId && await installedTree() === originalTree,
          "a missing comparison digest is not evidence that the goof changed");
      } finally {
        renameSync(held, compiler);
      }
      await reopen(revision);
      await screen("Couldn’t preview the current overlay");
      await click("Resume build");
      const updated = await waitFor(async () => {
        const job = await get();
        return job.stage === "done" || job.stage === "failed" ? job : null;
      }, { timeout: 60000, label: "revision delivered after recovery" });
      const changeTrace = await desktop.rpc("creation.trace", { jobId: revisionId });
      assert(updated.stage === "done" && updated.contract.approvedAt === saved.contract.approvedAt &&
        changeTrace.agentSteps.filter(step => step.kind === "model_call").length === 1 &&
        await installedTree() !== originalTree &&
        readFileSync(join(profile, "workspace", "goofs", done.result.goofId, "view.tsx"), "utf8").includes("#00ff00"),
        "resume installs the approved change");

      const { goofId } = done.result;
      const green = await desktop.rpc("goofs.export", { goofId });
      for (const [stage, archive] of [["accepting", bytesBase64], ["building", green.bytesBase64]]) {
        await reopen({ ...background("blue", "#0000ff"), ...checker.env });
        await replaceDuringPause(desktop, checker, goofId, stage, archive);
      }
    }
  } finally {
    await desktop.close();
  }
}

async function replaceDuringPause(desktop, checker, goofId, stage, bytesBase64) {
  const installed = async () => (await desktop.rpc("goofs.list")).goofs.find(g => g.id === goofId);
  const base = await installed();
  const { id: jobId } = await desktop.rpc("creation.revise", { goofId, message: "Give the score a blue background." });
  const job = () => desktop.rpc("creation.get", { jobId });
  await waitFor(async () => (await job()).stage === "awaiting_contract", { label: "blue background approval" });
  checker.hold();
  await desktop.rpc("creation.approve", { jobId });
  await checker.breakAt(stage, job);
  const paused = await waitFor(async () => {
    const current = await job();
    return current.stage === "interrupted" && current;
  }, { timeout: 30000, label: `pause the revision during ${stage}` });
  assert(paused.result.interruptedStage === stage && Boolean(paused.result.candidateId) === (stage === "building") &&
    paused.contract.approvedAt && !paused.result.sessionId, "pause before and after the candidate is staged");
  checker.restore();

  const staged = await desktop.rpc("goofs.import", { bytesBase64 });
  assert(staged.ok, "the replacement score validates");
  await desktop.rpc("goofs.importDecide", {
    sessionId: staged.id, decision: "replace_archive",
    consents: staged.preview.requiredPermissions.map(({ action, resource }) => ({ action, resource, effect: "allow" })),
  });
  const replacement = await installed();
  assert(!replacement.stale && replacement.version === base.version && replacement.treeSha256 !== base.treeSha256,
    "import replaced the score without changing the version");
  await desktop.rpc("creation.resume", { jobId });
  const result = await waitFor(async () => {
    const current = await job();
    return ["done", "failed", "interrupted"].includes(current.stage) && current;
  }, { timeout: 60000, label: "resume against a different installation" });
  const { agentSteps, events } = await desktop.rpc("creation.trace", { jobId });
  const calls = agentSteps.filter(step => step.kind === "model_call").length;
  assert(result.stage === "failed" && result.error?.tag === "tree_changed" && !result.result.sessionId &&
    calls === 0 && !events.some(e => ["build_started", "verification", "delivered"].includes(e.kind)) &&
    (await installed()).treeSha256 === replacement.treeSha256,
    `refuse to resume ${stage} on a different tree: ${result.stage}, ${result.error?.tag}, builder calls: ${calls}`);
}

async function cancelCheck(stage) {
  const profile = tempDir("goofs-e2e-preview-cancel-");
  const checker = checkerSwitch(profile);
  const scripts = scoreBuildScripts(profile, 0, null);
  const desktop = await startDesktop({ profile, env: { ...scripts, ...checker.env } });
  try {
    const { id: jobId } = await desktop.rpc("creation.start", { description: "chats raise the score" });
    const job = () => desktop.rpc("creation.get", { jobId });
    await waitFor(async () => (await job()).stage === "awaiting_contract", { label: "ready for approval" });
    checker.hold();
    await desktop.rpc("creation.approve", { jobId });
    await checker.breakAt(stage, job, "touch started\nsleep 90 & wait");
    await waitFor(() => scratch(profile).some(name => existsSync(join(profile, name, "started"))),
      { label: `checker running during ${stage}`, timeout: 30000 });
    assert((await job()).stage === stage, `cancel hits ${stage}`);
    await desktop.rpc("creation.cancel", { jobId });
    await waitFor(() => scratch(profile).length === 0, { label: `cancel stopped ${stage} checker`, timeout: 3000 });
    const trace = await desktop.rpc("creation.trace", { jobId });
    assert((await job()).stage === "cancelled" && !trace.events.some(e => e.kind === "delivered"),
      `cancel during ${stage} keeps the job cancelled`);
    assert(trace.events.filter(e => e.kind === "model_call" && e.payload.stage === "acceptance").length === Number(stage !== "accepting")
      && trace.agentSteps.filter(step => step.kind === "model_call").length === Number(stage === "verifying"),
      `no new model calls on cancel during ${stage}`);
  } finally {
    await desktop.close();
  }
}

async function repairBlockedView() {
  const profile = tempDir("goofs-e2e-blocked-view-");
  const env = scoreBuildScripts(profile, 0, "export default function View() { for (;;) {} }");
  const turns = JSON.parse(readFileSync(env.GOOFS_TEST_AGENT_SCRIPT));
  turns.push({ tool_calls: [
    { tool: "write_file", path: "view.tsx", content: "export default function View() { return <div>Score</div>; }" },
    { tool: "finish", summary: "Fixed rendering", caveats: [] },
  ] });
  writeScripts(profile, null, turns);
  const desktop = await startDesktop({ profile, env });
  try {
    const { id: jobId } = await desktop.rpc("creation.start", { description: "chats raise the score" });
    const job = () => desktop.rpc("creation.get", { jobId });
    await waitFor(async () => (await job()).stage === "awaiting_contract", { label: "ready for approval" });
    await desktop.rpc("creation.approve", { jobId });
    const result = await waitFor(async () => {
      const current = await job();
      return ["done", "failed", "interrupted"].includes(current.stage) && current;
    }, { timeout: 120000, label: "repair a blocked view" });
    const trace = await desktop.rpc("creation.trace", { jobId });
    const rounds = trace.events.filter(e => e.kind === "verification").map(e => e.payload);
    assert(result.stage === "done" && rounds.length === 2 && !rounds[0].ok && rounds[0].testsOk &&
      rounds[0].failures.some(f => f.includes("preview_failed")) && rounds[1].ok,
      `a broken view reaches repair rather than checker recovery: ${result.stage}`);
    assert(trace.agentSteps.filter(step => step.kind === "model_call").length === 2 &&
      trace.events.filter(e => e.kind === "model_call" && e.payload.stage === "acceptance").length === 1,
      "the same approved plan delivers after one repair");
  } finally {
    await desktop.close();
  }
}

export default async function run() {
  await checkRecovery(true);
  await checkRecovery(false);
  await repairBlockedView();
  if (process.platform === "linux") {
    for (const stage of ["accepting", "building", "verifying"]) await cancelCheck(stage);
  }
}

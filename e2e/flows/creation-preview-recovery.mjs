import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { linkProfileResources, startDesktop } from "../lib/desktop.mjs";
import { assert, tempDir, waitFor } from "../lib/util.mjs";
import { scoreBuildScripts, writeScripts } from "./creation-flow.mjs";

function checkerSwitch(profile) {
  linkProfileResources(profile);
  const runtime = join(profile, "resources/verifier");
  const working = join(profile, "working");
  let attempt = 0;
  return {
    program: join(runtime, "electron"),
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

async function afterAcceptanceCall(desktop, jobId) {
  await waitFor(async () => (await desktop.rpc("creation.events", { jobId })).events
    .some(e => e.kind === "model_call" && e.payload.stage === "acceptance"),
    { interval: 10, timeout: 15000, label: "first check passed, acceptance answered" });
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
  const view = viewerOverlay ? "export default function View() { return <div>Score</div>; }" : null;
  const checker = checkerSwitch(profile);
  checker.hide();
  const env = {
    ...scoreBuildScripts(profile, viewerOverlay ? 0 : 1500, view), TMPDIR: profile,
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
    await click("Resume build");
    let submitted;
    if (!viewerOverlay) {
      if (process.platform === "linux") {
        await afterAcceptanceCall(desktop, jobId);
        checker.hide();
        const frozen = await waitFor(async () => {
          const current = await job();
          return current.stage === "interrupted" ? current : null;
        }, { timeout: 30000, label: "checker missing after acceptance" });
        assert(frozen.result.interruptedStage === "building" && frozen.contract.acceptanceDigest &&
          !frozen.result.sessionId, "frozen tests survive without starting the builder");
        checker.restore();
        await reopen(env);
        await screen("Resume build");
        await click("Resume build");
      }
      await waitFor(async () => (await job()).result?.sessionId, { timeout: 30000, label: "builder running" });
      checker.hide();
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
      const revision = writeScripts(profile, {
        interpret: [{ outcome: "delta", visualChange: { direction: "Give the score a green background.", redesign: false } }],
      }, [{ tool_calls: [
        { tool: "write_file", path: "view.tsx", content: view.replace("<div>", '<div style={{background:"#00ff00",width:120}}>') },
        { tool: "finish", summary: "Green score", caveats: [] },
      ] }]);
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
      await reopen(revision);
      await screen("Resume build");
      await click("Resume build");
      const updated = await waitFor(async () => {
        const job = await get();
        return job.stage === "done" || job.stage === "failed" ? job : null;
      }, { timeout: 60000, label: "revision delivered after recovery" });
      assert(updated.stage === "done" && updated.contract.approvedAt === saved.contract.approvedAt &&
        await installedTree() !== originalTree &&
        readFileSync(join(profile, "workspace", "goofs", done.result.goofId, "view.tsx"), "utf8").includes("#00ff00"),
        "resume installs the approved change");
    }
  } finally {
    await desktop.close();
  }
}

async function cancelCheck(stage) {
  const profile = tempDir("goofs-e2e-preview-cancel-");
  const checker = checkerSwitch(profile);
  const scripts = scoreBuildScripts(profile, 1000, null);
  const desktop = await startDesktop({ profile, env: { ...scripts, TMPDIR: profile } });
  try {
    const { id: jobId } = await desktop.rpc("creation.start", { description: "chats raise the score" });
    const job = () => desktop.rpc("creation.get", { jobId });
    await waitFor(async () => (await job()).stage === "awaiting_contract", { label: "ready for approval" });
    if (stage !== "accepting") {
      await desktop.rpc("creation.approve", { jobId });
      if (stage === "building") await afterAcceptanceCall(desktop, jobId);
      else await waitFor(async () => (await job()).result?.sessionId, { label: "builder running", timeout: 30000 });
    }
    checker.hide();
    writeFileSync(checker.program, "#!/bin/sh\ntouch started\nsleep 90 & wait\n", { mode: 0o700 });
    if (stage === "accepting") await desktop.rpc("creation.approve", { jobId });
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

export default async function run() {
  await checkRecovery(true);
  await checkRecovery(false);
  if (process.platform === "linux") {
    for (const stage of ["accepting", "building", "verifying"]) await cancelCheck(stage);
  }
}

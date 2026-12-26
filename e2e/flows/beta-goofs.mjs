import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser, prepareBrowserEnv } from "../lib/browser.mjs";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, tempDir, waitFor } from "../lib/util.mjs";
import { scoreBuildScripts } from "./creation-flow.mjs";

const view = `import { Text } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return <Text>{"Score: " + state.score}</Text>;
}
`;

async function generate(desktop, checker) {
  const { id: jobId } = await desktop.rpc("creation.start", { description: "chats raise the score" });
  async function expectStage(stage) {
    const job = await waitFor(async () => {
      const current = await desktop.rpc("creation.get", { jobId });
      return [stage, "failed", "cancelled", "blocked", "interrupted"].includes(current.stage) ? current : null;
    }, { timeout: 120_000, interval: 200, label: `creation ${stage}` });
    assertEqual(job.stage, stage, `creation ${stage}: ${job.error?.tag ?? "unexpected stage"}`);
    return job;
  }
  const review = await expectStage("awaiting_contract");
  assert(review.contract.viewerOverlay, "the approved plan includes the viewer overlay");
  if (checker) {
    // Only the disposable Windows profile has a private copy of the packaged checker.
    const icu = join(checker, "icudtl.dat");
    renameSync(icu, icu + ".off");
    try {
      await desktop.rpc("creation.approve", { jobId });
      const paused = await expectStage("interrupted");
      const { events } = await desktop.rpc("creation.events", { jobId });
      assert(paused.error?.tag === "preview_unavailable" && paused.contract.approvedAt &&
        !events.some(e => e.kind === "build_started" || (e.kind === "model_call" && e.payload.stage === "acceptance")),
        "incomplete checker saves approval before any build spend");
      assert(!existsSync(join(checker, "debug.log")), "missing ICU did not crash the checker");
    } finally {
      renameSync(icu + ".off", icu);
    }
    await desktop.rpc("creation.resume", { jobId });
  } else {
    await desktop.rpc("creation.approve", { jobId });
  }
  const done = await expectStage("done");
  assert(done.contract.acceptanceDigest && done.result.verification.ok, "approved acceptance tests passed");
  assertEqual(done.result.goofId, "chats-raise-the-score", "delivered the scripted counter");
  return done.result.goofId;
}

async function play(desktop, browser, { goofId, origin, field, after, text, label }) {
  const before = 0;
  const { goofs } = await desktop.rpc("goofs.list");
  assertEqual(goofs.find(goof => goof.id === goofId)?.origin, origin, `${goofId} installed`);
  const { capability } = await desktop.rpc("instances.create", { goofId, id: origin }, 60_000);
  const instance = { instanceId: origin };
  const started = await desktop.rpc("instances.start", instance, 60_000);
  assertEqual(started.status, "running", `${goofId} started`);
  assertEqual(started.state[field], before, `${goofId} initial state`);

  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.name));
  const response = await page.goto(`${desktop.ready.url}/obs/${origin}?key=${capability}`);
  assertEqual(response.status(), 200, `${goofId} overlay loaded`);
  const overlay = page.frameLocator("iframe");
  const output = field === "meter" ? overlay.getByText("Chaos", { exact: true }).locator("..") : overlay;
  const visible = value => output.getByText(label(value), { exact: true }).waitFor({ state: "visible" });
  await visible(before);
  const updated = await desktop.rpc("instances.event", { ...instance, event: { type: "chat", user: "alice", text } });
  assertEqual(updated.state[field], after, `${goofId} handled chat`);
  await visible(after);
  assertEqual(errors, [], `${goofId} overlay page errors`);
  await page.close();
  assertEqual((await desktop.rpc("instances.stop", instance)).status, "stopped", `${goofId} stopped`);
  console.log(`${goofId}: ${label(before)} -> ${label(after)}`);
}

export default async function run() {
  prepareBrowserEnv();
  const profile = tempDir("goofs beta ");
  const embeddedResources = process.platform === "win32" && !!process.env.GOOFS_UPDATE_VERSION;
  const resources = embeddedResources ? join(profile, "resources", process.env.GOOFS_UPDATE_VERSION) : null;
  const missing = join(profile, "missing");
  const desktop = await startDesktop({
    profile, embeddedResources, readyTimeoutMs: 60_000,
    env: {
      ...scoreBuildScripts(profile, 0, view), TMP: profile, TEMP: profile,
      GOOFS_CHROMIUM: missing, GOOFS_BROWSER: missing, PLAYWRIGHT_BROWSERS_PATH: missing,
    },
  });
  let browser;
  try {
    if (resources) {
      assert(existsSync(join(resources, "node/node.exe")), "extracted the embedded Windows runtime");
      assert(existsSync(join(resources, "verifier/electron.exe")), "extracted the embedded overlay checker");
    }
    browser = await launchBrowser();
    await play(desktop, browser, {
      goofId: "chat-chaos-meter", origin: "builtin", field: "meter",
      text: "!chaos 50", after: 50, label: n => `${n}%`,
    });
    const generated = await generate(desktop, resources && join(resources, "verifier"));
    await play(desktop, browser, {
      goofId: generated, origin: "workspace", field: "score",
      text: "hello", after: 1, label: n => `Score: ${n}`,
    });
  } finally {
    await browser?.close();
    await desktop.close();
  }
}

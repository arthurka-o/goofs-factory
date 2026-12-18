import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, tempDir, waitFor } from "../lib/util.mjs";

const PROMPT_ITEM = "When a viewer chats, the goof raises its score by one.";

const TWO_CHAT_TEST = `export const scenarios = [
  {
    id: "item-1",
    description: "Each chat message raises the score by one.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "alice", body: "hello" } },
        expect: [{ path: "score", equals: 1 }],
      },
      {
        atMs: 100,
        event: { type: "chat", message: { id: "m2", author: "bob", body: "yo" } },
        expect: [{ path: "score", equals: 2 }],
      },
    ],
  },
];
`;

const FIXED_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "chat-score",
  initialState: { score: 0, label: "idle", active: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        await ctx.setState({ score: ctx.state.score + 1, label: "counting", active: true });
      }
    }
  },
});
`;

function contractAnswer(items = [{ text: PROMPT_ITEM, outward: false }]) {
  return { outcome: "contract", reason: "", items };
}

function writeScripts(profile, creation, agent) {
  const creationPath = join(profile, "creation-script.json");
  const agentPath = join(profile, "agent-script.json");
  if (creation) writeFileSync(creationPath, JSON.stringify(creation, null, 2));
  if (agent) writeFileSync(agentPath, JSON.stringify(agent, null, 2));
  return {
    GOOFS_TEST_CREATION_SCRIPT: creationPath,
    GOOFS_TEST_AGENT_SCRIPT: agentPath,
  };
}

async function waitStage(desktop, jobId, stages, timeout = 30000) {
  const wanted = new Set(Array.isArray(stages) ? stages : [stages]);
  return waitFor(async () => {
    const job = await desktop.rpc("creation.get", { jobId });
    return wanted.has(job.stage) ? job : null;
  }, { timeout, label: "stage " + [...wanted].join("/") });
}

async function withDesktop(creation, agent, fn) {
  const profile = tempDir("goofs-e2e-creation-flow-");
  const env = writeScripts(profile, creation, agent);
  const desktop = await startDesktop({ profile, env });
  try {
    return await fn(desktop, profile);
  } finally {
    if (desktop) await desktop.close();
  }
}

async function caseInterpretAndEdits() {
  await withDesktop(
    {
      interpret: [
        {
          outcome: "narrow",
          reason: "Reading chat is possible; reading the screen is not.",
          dropped: "read my screen",
          buildable: "When a viewer chats, read it aloud.",
          items: [],
        },
        contractAnswer([
          { text: PROMPT_ITEM, outward: false },
          { text: "The goof remembers its score after a restart.", outward: false },
        ]),
        { outcome: "blocked", reason: "The request runs on the streamer's behalf without consent.", missing: "twitch.chat.send", items: [] },
      ],
      delta: [
        {
          outcome: "contract",
          items: [
            { id: "item-2", text: "The goof remembers its score after a restart.", outward: false, problem: "say what survives: score or history" },
            { id: "item-3", text: "The goof posts a notice in chat.", outward: true, problem: "" },
          ],
        },
        {
          outcome: "contract",
          items: [
            { id: "item-2", text: "The goof remembers its score after a restart.", outward: true, problem: "" },
            { id: "item-3", text: "The goof posts a notice in chat.", outward: false, problem: "" },
          ],
        },
      ],
    },
    null,
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "Read chat aloud and read my screen" });
      const parked = await waitStage(desktop, started.id, "blocked");
      assert(parked.result.outcome === "narrow" && parked.result.buildable === "When a viewer chats, read it aloud.", "a narrow request parks with a buildable description");
      const narrowed = await desktop.rpc("creation.narrow", { jobId: started.id });
      assert(narrowed.stage === "interpreting" && narrowed.description === "When a viewer chats, read it aloud.", "choosing narrow rewrites the request and re-interprets");
      const ready = await waitStage(desktop, started.id, "awaiting_contract");
      assertEqual(ready.contract.items.map((item) => item.id), ["item-1", "item-2"], "interpret assigns stable item ids");

      const blockedEdit = await desktop.rpc("creation.edit", {
        jobId: started.id,
        items: [
          { id: "item-1", text: PROMPT_ITEM, outward: false },
          { id: "item-2", text: "The goof remembers its score after a restart.", outward: true },
          { text: "The goof posts a notice in chat.", outward: true },
        ],
      });
      assert(blockedEdit.problems.length === 1 && blockedEdit.problems[0].id === "item-2", "a parked delta returns per-item problems");
      assert(blockedEdit.contract.revision === 1 && blockedEdit.changedIds.length === 0, "a parked edit does not bump the revision");
      const afterParked = await desktop.rpc("creation.get", { jobId: started.id });
      assert(afterParked.result.outcome === "parked" && afterParked.contract.revision === 1, "the job records the parked edit without saving it");

      const cleanEdit = await desktop.rpc("creation.edit", {
        jobId: started.id,
        items: [
          { id: "item-1", text: PROMPT_ITEM, outward: false },
          { id: "item-2", text: "The goof remembers its score after a restart.", outward: true },
          { text: "The goof posts a notice in chat.", outward: true },
        ],
      });
      assert(cleanEdit.contract.revision === 2 && cleanEdit.changedIds.length === 1 && cleanEdit.addedIds.length === 1, "only changed and added ids are reported");
      assert(cleanEdit.contract.items.find((item) => item.id === "item-2").outward === true, "delta validation updates outward for judged items");
      assert(cleanEdit.contract.items.find((item) => item.id === "item-3").outward === false, "added item outward comes from delta validation");

      const unchanged = await desktop.rpc("creation.edit", {
        jobId: started.id,
        items: cleanEdit.contract.items.filter((item) => item.status === "active").map((item) => ({
          id: item.id,
          text: item.text,
          outward: item.outward,
        })),
      });
      assert(unchanged.contract.revision === 2 && unchanged.changedIds.length === 0, "an unchanged edit never calls delta validation");

      const blockedJob = await desktop.rpc("creation.start", { description: "Post a message on my behalf" });
      const blocked = await waitStage(desktop, blockedJob.id, "blocked");
      assert(blocked.result.outcome === "blocked" && blocked.result.missing === "twitch.chat.send", "a blocked request carries its missing capability");
      const cancelled = await desktop.rpc("creation.cancel", { jobId: blockedJob.id });
      assert(cancelled.stage === "cancelled", "a blocked job can be cancelled");
    }
  );
}

async function caseAcceptanceRetryFailure() {
  await withDesktop(
    {
      interpret: [contractAnswer()],
      acceptance: [
        { source: "export const scenarios = [];" },
        { source: "export const scenarios = [" },
      ],
    },
    null,
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      const ready = await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const failed = await waitStage(desktop, started.id, "failed");
      assert(failed.error && failed.error.tag === "acceptance_invalid", "two invalid acceptance answers fail with acceptance_invalid");
      const listed = await desktop.rpc("goofs.list");
      assert(!listed.goofs.some((goof) => goof.id === "chats-raise-the-score"), "an invalid acceptance never installs a goof");
    }
  );
}

async function caseBuildRepairAndDeniedTestWrite() {
  await withDesktop(
    {
      interpret: [contractAnswer()],
      acceptance: [{ source: TWO_CHAT_TEST }],
    },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "logic.test.ts", content: "export const scenarios = [];" },
          { tool: "finish", summary: "first attempt", caveats: ["none"] },
        ],
      },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
          { tool: "finish", summary: "fixed the chat loop", caveats: ["kept starter view"] },
        ],
      },
    ],
    async (desktop, profile) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const done = await waitStage(desktop, started.id, "done");
      assert(done.result.summary === "fixed the chat loop", "delivery records the finish summary");
      assertEqual(done.result.caveats, ["kept starter view"], "delivery records finish caveats");
      assert(done.result.verification.ok === true && done.contract.acceptanceDigest, "delivery records the passing verifier and frozen digest");
      const events = await desktop.rpc("creation.events", { jobId: started.id });
      assert(events.events.some((event) => event.kind === "verifier_failed"), "the first attempt failed verification in the same session");
      assert(events.events.some((event) => event.kind === "delivered"), "the build was delivered after the repair");

      const session = await desktop.rpc("agent.session.get", { sessionId: done.result.sessionId });
      assert(session.kind === "build", "the build ran in a build-kind session");
      assert(
        session.messages.some((message) => message.role === "tool" && message.content.includes("acceptance test path is locked")),
        "writing the acceptance test file is denied in the build session"
      );
      assert(
        session.messages.some((message) => message.role === "user" && message.content.includes("deterministic verifier did not accept")),
        "verifier feedback is appended to the same build session"
      );
      assert(session.messages.filter((message) => message.role === "tool" && message.content.includes('"tool":"build.finish"')).length === 2, "one session carried both the first attempt and the repair");

      const goofDir = join(profile, "workspace", "goofs", "chats-raise-the-score");
      assert(readFileSync(join(goofDir, "logic.test.ts"), "utf8") === TWO_CHAT_TEST.trim(), "the frozen acceptance test file was installed unchanged");
      assert(readFileSync(join(goofDir, "logic.ts"), "utf8").includes("for (;;)"), "the repaired logic was installed");
      const validation = await desktop.rpc("goofs.validate", { goofId: "chats-raise-the-score" });
      assert(validation.ok === true, "the delivered goof validates");
    }
  );
}

async function caseStuck() {
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    [
      { tool_calls: [{ tool: "finish", summary: "no change", caveats: [] }] },
      { tool_calls: [{ tool: "finish", summary: "still no change", caveats: [] }] },
    ],
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const failed = await waitStage(desktop, started.id, "failed");
      assert(failed.error && failed.error.tag === "stuck", "the same verifier signature twice ends stuck");
      const events = await desktop.rpc("creation.events", { jobId: started.id });
      assertEqual(events.events.filter((event) => event.kind === "verifier_failed").length, 1, "the stuck build only sent one verifier retry");
    }
  );
}

async function caseBudgetStop() {
  const agent = [];
  for (let index = 0; index < 23; index += 1) {
    agent.push({ tool_calls: [{ tool: "list_files", path: "." }] });
  }
  agent.push({ message: "budget summary" });
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    agent,
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const failed = await waitStage(desktop, started.id, "failed", 45000);
      assert(failed.error && failed.error.tag === "budget_exhausted", "budget exhaustion fails with budget_exhausted");
    }
  );
}

async function caseCancel() {
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    [{ delayMs: 1500, tool_calls: [{ tool: "finish", summary: "too late", caveats: [] }] }],
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      await waitStage(desktop, started.id, "building");
      const cancelled = await desktop.rpc("creation.cancel", { jobId: started.id });
      assert(cancelled.stage === "cancelled", "a building job can be cancelled");
      await new Promise((resolve) => setTimeout(resolve, 1800));
      const after = await desktop.rpc("creation.get", { jobId: started.id });
      assert(after.stage === "cancelled", "the build worker never overrides a cancelled job");
      const events = await desktop.rpc("creation.events", { jobId: started.id });
      assert(!events.events.some((event) => event.kind === "delivered"), "a cancelled build is never delivered");
    }
  );
}

async function caseRestartAwaitingAndInterrupted() {
  const profile = tempDir("goofs-e2e-creation-restart-");
  writeScripts(profile, { interpret: [contractAnswer()] }, null);
  let desktop = await startDesktop({ profile, env: writeScripts(profile, { interpret: [contractAnswer()] }, null) });
  let waiting;
  try {
    const started = await desktop.rpc("creation.start", { description: "waiting contract" });
    waiting = await waitStage(desktop, started.id, "awaiting_contract");
    await desktop.close({ keepProfile: true });

    const delayed = { delayMs: 8000, ...contractAnswer() };
    desktop = await startDesktop({ profile, env: writeScripts(profile, { interpret: [delayed] }, null) });
    const restored = await desktop.rpc("creation.get", { jobId: waiting.id });
    assert(restored.stage === "awaiting_contract" && restored.contract.revision === waiting.contract.revision, "awaiting_contract survives a restart untouched");
    const active = await desktop.rpc("creation.start", { description: "interrupted soon" });
    assert(active.stage === "interpreting", "the delayed job starts interpreting");
    await desktop.close({ keepProfile: true });

    desktop = await startDesktop({ profile, env: writeScripts(profile, { interpret: [contractAnswer()] }, null) });
    const interrupted = await desktop.rpc("creation.get", { jobId: active.id });
    assert(interrupted.stage === "interrupted", "an active job becomes interrupted after a restart");
    const resumed = await desktop.rpc("creation.resume", { jobId: active.id });
    assert(resumed.stage === "interpreting", "resuming an interrupted interpreting job re-enters interpreting");
    const finished = await waitStage(desktop, active.id, "awaiting_contract");
    assert(finished.contract.items.length === 1, "the resumed interpret worker reaches a contract");
    const events = await desktop.rpc("creation.events", { jobId: active.id });
    assert(events.events.some((event) => event.kind === "interrupted") && events.events.some((event) => event.kind === "resumed") && events.events.some((event) => event.kind === "contract_ready"), "the event log records interrupt, resume and contract");
  } finally {
    if (desktop) await desktop.close();
  }
}

export default async function run() {
  await caseInterpretAndEdits();
  await caseAcceptanceRetryFailure();
  await caseBuildRepairAndDeniedTestWrite();
  await caseStuck();
  await caseBudgetStop();
  await caseCancel();
  await caseRestartAwaitingAndInterrupted();
}

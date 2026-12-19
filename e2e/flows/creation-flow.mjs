import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, expectRpcError, tempDir, waitFor } from "../lib/util.mjs";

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


const MALFORMED_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

function initialActive(): boolean {
  return false;
}

export default defineGoof<State>({
  name: "chat-score",
  initialState: { score: 0, label: "idle", active: initialActive() },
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

const ITEM1_BODY = `{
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
  }`;

const BASE_REVISION_TEST = `export const scenarios = [
  ${ITEM1_BODY},
  {
    id: "item-2",
    description: "A tick marks the goof active.",
    steps: [
      {
        atMs: 0,
        event: { type: "tick" },
        expect: [{ path: "active", equals: true }],
      },
    ],
  },
  {
    id: "item-3",
    description: "A tick before any chat keeps the score at zero.",
    steps: [
      {
        atMs: 0,
        event: { type: "tick" },
        expect: [{ path: "score", equals: 0 }],
      },
    ],
  },
];
`;

const REVISION_PROPOSED = `export const scenarios = [
  ${ITEM1_BODY},
  {
    id: "item-2",
    description: "A tick sets the label to alive.",
    steps: [
      {
        atMs: 0,
        event: { type: "tick" },
        expect: [{ path: "label", equals: "alive" }],
      },
    ],
  },
  {
    id: "item-4",
    description: "A reset chat clears the score.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "alice", body: "hello" } },
        expect: [{ path: "score", equals: 1 }],
      },
      {
        atMs: 100,
        event: { type: "chat", message: { id: "m2", author: "alice", body: "reset" } },
        expect: [{ path: "score", equals: 0 }],
      },
    ],
  },
];
`;

const REVISION_TAMPERED_TEST = REVISION_PROPOSED.replace(
  'expect: [{ path: "score", equals: 1 }]',
  'expect: [{ path: "score", equals: 9 }]'
);

const REVISION_ALLOWED_TEST = REVISION_PROPOSED.replace(
  'expect: [{ path: "label", equals: "alive" }]',
  'expect: [{ path: "label", equals: "alive" }, { path: "active", equals: true }]'
);

const REVISION_BASE_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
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
      } else if (event.type === "tick") {
        await ctx.setState({ active: true });
      }
    }
  },
});
`;

const REVISION_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "chat-score",
  initialState: { score: 0, label: "idle", active: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        if (event.message.body === "reset") {
          await ctx.setState({ score: 0, label: "idle", active: true });
        } else {
          await ctx.setState({ score: ctx.state.score + 1, label: "counting", active: true });
        }
      } else if (event.type === "tick") {
        await ctx.setState({ active: true, label: "alive" });
      }
    }
  },
});
`;


const REVISION_UI_TEST = `export const scenarios = [
  {
    id: "item-1",
    description: "Each chat raises the score by two.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "m1", author: "alice", body: "hello" } },
        expect: [{ path: "score", equals: 2 }],
      },
    ],
  },
];
`;

const REVISION_UI_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "chat-score",
  initialState: { score: 0, label: "idle", active: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        await ctx.setState({ score: ctx.state.score + 2, label: "counting", active: true });
      }
    }
  },
});
`;

const BINGO_ITEM_TEXT = "Two chat suggestions wait until I pick the second for a square, mark it, then reset.";
const BINGO_GOOF_ID = "pick-a-chat-bingo-square";
const BINGO_TEST = `export const scenarios = [
  {
    id: "item-1",
    description: "Chat suggestions stay unpicked until the host picks the second, marks it, and resets.",
    seed: 1,
    steps: [
      {
        atMs: 0,
        event: { type: "chat", message: { id: "s1", author: "alice", body: "cat jumps" } },
        expect: [
          { path: "suggestions", equals: ["cat jumps"] },
          { path: "selected", equals: "" },
          { path: "marked", equals: false },
        ],
      },
      {
        atMs: 100,
        event: { type: "chat", message: { id: "s2", author: "bob", body: "dog naps" } },
        expect: [
          { path: "suggestions", equals: ["cat jumps", "dog naps"] },
          { path: "selected", equals: "" },
          { path: "marked", equals: false },
        ],
      },
      {
        atMs: 200,
        event: { type: "control", id: "pick", value: "second" },
        expect: [
          { path: "selected", equals: "dog naps" },
          { path: "marked", equals: false },
        ],
      },
      {
        atMs: 300,
        event: { type: "control", id: "mark", value: true },
        expect: [
          { path: "selected", equals: "dog naps" },
          { path: "marked", equals: true },
        ],
      },
      {
        atMs: 400,
        event: { type: "control", id: "reset", value: true },
        expect: [
          { path: "suggestions", equals: [] },
          { path: "selected", equals: "" },
          { path: "marked", equals: false },
        ],
      },
    ],
  },
];
`;

const BINGO_STATE = `export type State = {
  suggestions: string[];
  selected: string;
  marked: boolean;
};

export const stateContract = {
  id: "pick-a-chat-bingo-square",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["suggestions", "selected", "marked"],
    properties: {
      suggestions: { type: "array", items: { type: "string", maxLength: 64 } },
      selected: { type: "string", maxLength: 64 },
      marked: { type: "boolean" },
    },
  },
};
`;

const BINGO_CONTROLS = `export const controls = [
  { id: "pick", label: "Pick suggestion", kind: "select", options: ["first", "second"], default: "first" },
  { id: "mark", label: "Mark square", kind: "button" },
  { id: "reset", label: "Reset board", kind: "button" },
];
`;

const BINGO_LOGIC = `import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "chat-bingo",
  initialState: { suggestions: [], selected: "", marked: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "chat") {
        const body = event.message.body.slice(0, 64);
        const suggestions = [...ctx.state.suggestions, body].slice(-8);
        await ctx.setState({ suggestions });
      } else if (event.type === "control") {
        if (event.id === "pick") {
          const index = event.value === "second" ? 1 : event.value === "first" ? 0 : -1;
          if (index >= 0) {
            const suggestions = ctx.state.suggestions;
            await ctx.setState({ selected: suggestions[index] ?? "" });
          }
        } else if (event.id === "mark") {
          if (event.value === true && ctx.state.selected !== "") {
            await ctx.setState({ marked: true });
          }
        } else if (event.id === "reset") {
          await ctx.setState({ suggestions: [], selected: "", marked: false });
        }
      }
    }
  },
});
`;

const BINGO_VIEW = `import { Stack, Text } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction="column" gap="sm">
      <Text>{state.selected || "waiting for a pick"}</Text>
      <Text>{state.marked ? "marked" : "unmarked"}</Text>
    </Stack>
  );
}
`;

const BINGO_PANEL = `import { ui } from "@goofs/goof-sdk/panel";

export default function Panel() {
  return (
    <ui.screen title="Chat Bingo">
      <ui.column gap="sm">
        <ui.text id="selected" value="Selected square" bind="state.selected" />
        <ui.text id="marked" value="Marked" bind="state.marked" />
        <ui.row gap="sm">
          <ui.button id="mark" label="Mark square" action="action.mark" />
          <ui.button id="reset" label="Reset board" action="action.reset" />
        </ui.row>
      </ui.column>
    </ui.screen>
  );
}
`;

function contractAnswer(items = [{ text: PROMPT_ITEM, outward: false }], name = "Score Counter") {
  return { outcome: "contract", name, reason: "", items };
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
      assert(ready.contract.name === "Score Counter", "interpret returns a short goof name");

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
      const manifest = JSON.parse(readFileSync(join(goofDir, "goof.json"), "utf8"));
      assert(manifest.name === "Score Counter", "the starter goof.json uses the name generated by interpret");
      assert(readFileSync(join(goofDir, "logic.test.ts"), "utf8") === TWO_CHAT_TEST.trim(), "the frozen acceptance test file was installed unchanged");
      assert(readFileSync(join(goofDir, "logic.ts"), "utf8").includes("for (;;)"), "the repaired logic was installed");
      const validation = await desktop.rpc("goofs.validate", { goofId: "chats-raise-the-score" });
      assert(validation.ok === true, "the delivered goof validates");
    }
  );
}

async function caseValidationFeedbackAndMetrics() {
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: MALFORMED_LOGIC },
          { tool: "validate_goof", goof_id: "chats-raise-the-score" },
          { tool: "test_goof", goof_id: "chats-raise-the-score" },
          { tool: "finish", summary: "first malformed attempt", caveats: [] },
        ],
      },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
          { tool: "validate_goof", goof_id: "chats-raise-the-score" },
          { tool: "finish", summary: "fixed static initialState", caveats: [] },
        ],
      },
    ],
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const done = await waitStage(desktop, started.id, "done");
      const trace = await desktop.rpc("creation.trace", { jobId: started.id });
      const events = trace.events;
      const failedVerification = events.filter((event) => event.kind === "verification" && !event.payload.ok);
      assert(failedVerification.length === 1, "the malformed initialState fails one verifier round");
      assert(
        failedVerification[0].payload.failures.some((failure) => failure.includes("initial_state_not_static") && failure.includes("initialState.active") && failure.includes("function call")),
        "the verifier error names the bad initialState path and call"
      );
      assert(events.some((event) => event.kind === "verification" && event.payload.ok), "the repaired build passes verification");
      const modelCalls = events.filter((event) => event.kind === "model_call");
      assert(modelCalls.some((event) => event.payload.stage === "interpret" && event.payload.inputTokens > 0 && event.payload.outputTokens > 0), "creation events record interpret model tokens");
      assert(modelCalls.some((event) => event.payload.stage === "acceptance" && event.payload.inputTokens > 0 && event.payload.outputTokens > 0), "creation events record acceptance model tokens");
      assert(modelCalls.every((event) => typeof event.payload.durationMs === "number" && event.payload.model), "creation model calls record model and duration");
      const buildCalls = trace.agentSteps.filter((step) => step.kind === "model_call");
      assert(buildCalls.length >= 2 && buildCalls.every((step) => typeof step.payload.durationMs === "number" && typeof step.payload.outputTokens === "number"), "agent steps record build model calls per step");
      const toolSteps = trace.agentSteps.filter((step) => step.kind === "tool_call");
      const validateStep = toolSteps.find((step) => step.payload.tool === "goof.validate");
      assert(
        validateStep && validateStep.payload.errors.some((error) => error.includes("initial_state_not_static") && error.includes("initialState.active")) && validateStep.payload.resultBytes < 5000,
        "the build trace records a compact validate_goof result with the error"
      );
      assert(toolSteps.some((step) => step.payload.tool === "goof.test" && step.payload.errors.length > 0), "the build trace records goof.test errors");
      assert(trace.agentBudget && trace.agentBudget.steps > 0 && trace.creationMeter && trace.creationMeter.calls >= 2, "the trace exposes agent and creation budgets");
      const session = await desktop.rpc("agent.session.get", { sessionId: done.result.sessionId });
      const validateMessages = session.messages.filter((message) => message.role === "tool" && message.content.includes('"tool":"goof.validate"'));
      assert(
        validateMessages.length >= 1 && validateMessages[0].content.includes("initial_state_not_static") && validateMessages[0].content.includes("initialState.active") && validateMessages[0].content.length < 5000,
        "the builder sees the compact initialState error in its tool result"
      );
      assert(!validateMessages.some((message) => message.content.includes("data:image")), "validation tool results carry no embedded preview images");
    }
  );
}

async function caseIncompleteBuild() {
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [TWO_CHAT_TEST] },
    Array.from({ length: 3 }, () => ({ message: "I am done" })),
    async (desktop) => {
      const job = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, job.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: job.id });
      const failed = await waitStage(desktop, job.id, "failed");
      assertEqual(failed.error?.tag, "incomplete_build", "text-only stops do not masquerade as verifier failures");
      const { events } = await desktop.rpc("creation.events", { jobId: job.id });
      assert(!events.some(event => event.kind === "verification"), "the untouched starter never goes to verification");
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


async function caseTargetRevision() {
  const profile = tempDir("goofs-e2e-creation-revision-");
  const baseEnv = writeScripts(
    profile,
    {
      interpret: [
        contractAnswer([
          { text: PROMPT_ITEM, outward: false },
          { text: "The goof marks itself active after a tick.", outward: false },
          { text: "A tick before any chat keeps the score at zero.", outward: false },
        ]),
      ],
      acceptance: [{ source: BASE_REVISION_TEST }],
    },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: REVISION_BASE_LOGIC },
          { tool: "finish", summary: "initial build", caveats: [] },
        ],
      },
    ]
  );
  let desktop = await startDesktop({ profile, env: baseEnv });
  let goofId;
  let baseTestDigest;
  try {
    const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
    await waitStage(desktop, started.id, "awaiting_contract");
    await desktop.rpc("creation.approve", { jobId: started.id });
    const done = await waitStage(desktop, started.id, "done");
    goofId = done.result.goofId;
    assert(goofId && done.contract.revision === 1, "the initial build stores a revision-1 contract");
    baseTestDigest = done.contract.acceptanceDigest;
    const installed = readFileSync(join(profile, "workspace", "goofs", goofId, "logic.test.ts"), "utf8").trim();
    assert(installed === BASE_REVISION_TEST.trim(), "the initial acceptance file is installed");
    await desktop.close({ keepProfile: true });
    desktop = null;
  } finally {
    if (desktop) await desktop.close();
  }

  const revisionEnv = writeScripts(
    profile,
    {
      interpret: [
        {
          outcome: "delta",
          changes: [
            {
              id: "item-2",
              text: "The goof sets its label to alive after a tick.",
              outward: false,
            },
          ],
          removals: ["item-3"],
          additions: [
            {
              text: "When a chat message says reset, the goof sets its score to zero.",
              outward: false,
            },
          ],
        },
        { outcome: "answer", reply: "Each chat adds one to the score; reset clears it." },
      ],
      acceptance: [{ source: REVISION_PROPOSED }],
    },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: REVISION_LOGIC },
          { tool: "write_file", path: "logic.test.ts", content: REVISION_TAMPERED_TEST },
          { tool: "finish", summary: "first revision attempt", caveats: [] },
        ],
      },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: REVISION_LOGIC },
          { tool: "write_file", path: "logic.test.ts", content: REVISION_ALLOWED_TEST },
          { tool: "finish", summary: "revised tick and reset", caveats: ["adjusted a changed scenario"] },
        ],
      },
    ]
  );
  desktop = await startDesktop({ profile, env: revisionEnv });
  try {
    const started = await desktop.rpc("creation.revise", {
      goofId,
      message: "Make a tick say alive, add reset, and drop the idle tick rule.",
    });
    assert(started.mode === "revise" && started.goofId === goofId, "a revision job targets the goof");
    const ready = await waitStage(desktop, started.id, "awaiting_contract");
    assert(ready.contract.revision === 2, "the revision delta bumps the contract revision");
    assertEqual(
      ready.contract.items.filter((item) => item.status === "active").map((item) => item.id),
      ["item-1", "item-2", "item-4"],
      "the delta changes, removes and adds only the named items"
    );
    assertEqual(ready.result.changedIds, ["item-2"], "the delta reports changed ids");
    assertEqual(ready.result.removedIds, ["item-3"], "the delta reports removed ids");
    assertEqual(ready.result.addedIds, ["item-4"], "the delta reports added ids");

    await expectRpcError(
      desktop.rpc("creation.revise", { goofId, message: "Start a second change too." }),
      "conflict"
    );

    await desktop.rpc("creation.approve", { jobId: started.id });
    const done = await waitStage(desktop, started.id, "done");
    assert(done.contract.revision === 2, "delivery persists the new contract revision");
    assert(done.result.version, "delivery records the accepted version");
    assertEqual(
      done.result.revisionDelta,
      {
        unchangedIds: ["item-1"],
        changedIds: ["item-2"],
        addedIds: ["item-4"],
        removedIds: ["item-3"],
      },
      "the revision delta records the scenario plan"
    );
    const events = await desktop.rpc("creation.events", { jobId: started.id });
    assert(
      events.events.some(
        (event) =>
          event.kind === "verifier_failed" &&
          JSON.stringify(event.payload.failures).includes("unchanged scenario item-1 was modified")
      ),
      "the verifier rejects edits to an unchanged scenario"
    );
    assert(
      events.events.some((event) => event.kind === "delivered"),
      "the revision delivers after the same-session repair"
    );

    const session = await desktop.rpc("agent.session.get", { sessionId: done.result.sessionId });
    assert(
      session.messages.some(
        (message) =>
          message.role === "user" &&
          message.content.includes("deterministic verifier did not accept")
      ),
      "the revision build repairs inside one session"
    );
    const installedTest = readFileSync(join(profile, "workspace", "goofs", goofId, "logic.test.ts"), "utf8");
    assert(installedTest.includes('id: "item-1"') && installedTest.includes('expect: [{ path: "score", equals: 1 }]'), "the unchanged scenario body is preserved");
    assert(installedTest.includes('path: "active", equals: true'), "the changed scenario body may be edited during revision");
    assert(!installedTest.includes('id: "item-3"'), "the removed scenario is dropped from the acceptance file");
    assert(done.contract.acceptanceDigest !== baseTestDigest, "the delivered contract stores the new acceptance digest");

    const validation = await desktop.rpc("goofs.validate", { goofId });
    assert(validation.ok === true, "the revised goof validates");

    const question = await desktop.rpc("creation.revise", {
      goofId,
      message: "How does the score work?",
    });
    const answered = await waitStage(desktop, question.id, "answered");
    assert(answered.result.outcome === "answer" && answered.result.reply.includes("score"), "an answer-only revision returns the answer");
    assert(answered.result.version === undefined && answered.contract.revision === 2, "an answer-only revision creates no version");
  } finally {
    if (desktop) await desktop.close();
  }
}

async function caseModelRetryAndLength() {
  await withDesktop(
    {
      interpret: [contractAnswer()],
      acceptance: [
        { error: { tag: "vendor_error", message: "temporary outage", retryable: true } },
        { text: '{"source":"cut off', finishReason: "length" },
        { source: TWO_CHAT_TEST },
      ],
    },
    [
      { error: { tag: "vendor_error", message: "temporary outage", retryable: true } },
      { finishReason: "length", message: "still reasoning" },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
          { tool: "finish", summary: "done after retry", caveats: [] },
        ],
      },
    ],
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const done = await waitStage(desktop, started.id, "done");
      assert(done.result.summary === "done after retry", "the build completes after retry and length continuation");
      const session = await desktop.rpc("agent.session.get", { sessionId: done.result.sessionId });
      assert(
        session.messages.some((message) => message.role === "assistant" && message.content === "still reasoning"),
        "a length-stopped reply is kept and continued in the same session"
      );
    }
  );
}

async function caseNonRetryableFailure() {
  await withDesktop(
    {
      interpret: [contractAnswer()],
      acceptance: [
        { error: { tag: "unauthorized", message: "bad key", retryable: false } },
        { source: TWO_CHAT_TEST },
      ],
    },
    null,
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const failed = await waitStage(desktop, started.id, "failed");
      assert(failed.error && failed.error.tag === "unauthorized", "a non-retryable model failure is not retried");
    }
  );
  await withDesktop(
    { interpret: [contractAnswer()], acceptance: [{ source: TWO_CHAT_TEST }] },
    [
      { error: { tag: "transport_error", message: "certificate verify failed", retryable: false } },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
          { tool: "finish", summary: "would pass if retried", caveats: [] },
        ],
      },
    ],
    async (desktop) => {
      const started = await desktop.rpc("creation.start", { description: "chats raise the score" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const failed = await waitStage(desktop, started.id, "failed");
      assert(failed.error && failed.error.tag === "transport_error", "a non-retryable certificate failure is not retried");
    }
  );
}


async function caseManualBingoControl() {
  await withDesktop(
    { interpret: [contractAnswer([{ text: BINGO_ITEM_TEXT, outward: false }], "Chat Bingo")], acceptance: [{ source: BINGO_TEST }] },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "state.ts", content: BINGO_STATE },
          { tool: "write_file", path: "controls.ts", content: BINGO_CONTROLS },
          { tool: "write_file", path: "logic.ts", content: BINGO_LOGIC },
          { tool: "write_file", path: "view.tsx", content: BINGO_VIEW },
          { tool: "write_file", path: "panel.tsx", content: BINGO_PANEL },
          { tool: "finish", summary: "built the manual chat bingo picker", caveats: [] },
        ],
      },
    ],
    async (desktop, profile) => {
      const started = await desktop.rpc("creation.start", { description: "Pick a chat bingo square" });
      await waitStage(desktop, started.id, "awaiting_contract");
      await desktop.rpc("creation.approve", { jobId: started.id });
      const done = await waitStage(desktop, started.id, "done");
      assert(done.result.verification.ok === true, "the staged verifier accepts the manual bingo build");
      const events = await desktop.rpc("creation.events", { jobId: started.id });
      assert(events.events.some((event) => event.kind === "verification" && event.payload.ok), "the real staged verifier ran and passed");
      const manifest = JSON.parse(readFileSync(join(profile, "workspace", "goofs", BINGO_GOOF_ID, "goof.json"), "utf8"));
      assert(manifest.name === "Chat Bingo", "the delivered manifest keeps the generated name");
      assert(readFileSync(join(profile, "workspace", "goofs", BINGO_GOOF_ID, "logic.test.ts"), "utf8") === BINGO_TEST.trim(), "the frozen acceptance test was installed unchanged");

      await desktop.rpc("instances.create", { goofId: BINGO_GOOF_ID, id: "bingo-check" });
      await desktop.rpc("instances.start", { instanceId: "bingo-check" });
      const initial = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assertEqual(initial.state, { suggestions: [], selected: "", marked: false }, "the delivered goof starts with an empty board");

      await desktop.rpc("instances.event", { instanceId: "bingo-check", event: { type: "chat", user: "alice", text: "cat jumps" } });
      const first = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assertEqual(first.state, { suggestions: ["cat jumps"], selected: "", marked: false }, "the first chat is suggested but never picked automatically");

      await desktop.rpc("instances.event", { instanceId: "bingo-check", event: { type: "chat", user: "bob", text: "dog naps" } });
      const second = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assertEqual(second.state, { suggestions: ["cat jumps", "dog naps"], selected: "", marked: false }, "the second chat is suggested without an automatic first pick");

      await desktop.rpc("instances.controls.set", { instanceId: "bingo-check", controlId: "pick", value: "second" });
      const picked = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assert(picked.state.selected === "dog naps" && picked.state.selected !== "cat jumps", "the explicit pick control selects the second suggestion");
      assertEqual(picked.state.suggestions, ["cat jumps", "dog naps"], "picking keeps both suggestions");

      await desktop.rpc("instances.controls.set", { instanceId: "bingo-check", controlId: "mark", value: true });
      const marked = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assert(marked.state.marked === true && marked.state.selected === "dog naps", "the mark control marks the picked square");

      await desktop.rpc("instances.controls.set", { instanceId: "bingo-check", controlId: "reset", value: true });
      const reset = await desktop.rpc("instances.state", { instanceId: "bingo-check" });
      assertEqual(reset.state, { suggestions: [], selected: "", marked: false }, "the reset control clears suggestions, pick and mark");
    }
  );
}

async function caseCreationUi() {
  await withDesktop(
    {
      title: ["Score Counter"],
      interpret: [
        { ...contractAnswer(), delayMs: 2500 },
        {
          outcome: "delta",
          name: "Wrong Rename",
          changes: [
            {
              id: "item-1",
              text: "When a viewer chats, the goof raises its score by two.",
              outward: false,
            },
          ],
          removals: [],
          additions: [],
        },
        { outcome: "answer", reply: "Each chat adds two to the score." },
      ],
      delta: [
        {
          outcome: "clarify",
          reply: "Should every cheer add five points, or only once per stream?",
        },
        {
          outcome: "delta",
          name: "Cheer Counter",
          reply: "I made every cheer add five points.",
          changes: [
            {
              id: "item-1",
              text: "When someone chats or cheers, the goof raises its score.",
              outward: false,
            },
          ],
          removals: [],
          additions: [],
        },
      ],
      acceptance: [{ source: TWO_CHAT_TEST }, { source: REVISION_UI_TEST }],
    },
    [
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: FIXED_LOGIC },
          { tool: "finish", summary: "built the counter", caveats: [] },
        ],
      },
      {
        tool_calls: [
          { tool: "write_file", path: "logic.ts", content: REVISION_UI_LOGIC },
          { tool: "finish", summary: "changed the counter", caveats: [] },
        ],
      },
    ],
    async (desktop) => {
      const initial = await desktop.rpc("ui.start");
      assert(initial.screen === "Dashboard", "the headless UI starts on the Dashboard");
      const snapshot = async () => desktop.rpc("ui.snapshot", { waitMs: 80 });
      const waitUi = (predicate, label, timeout = 30000) =>
        waitFor(async () => {
          const current = await snapshot();
          return predicate(current) ? current : null;
        }, { timeout, interval: 100, label });
      const assertA11y = (snap, label) => {
        assert(snap.a11y && Array.isArray(snap.a11y.unnamedInteractive) && snap.a11y.unnamedInteractive.length === 0, label + " names every interactive control: " + JSON.stringify(snap.a11y?.unnamedInteractive?.slice(0, 5)));
      };
      await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: "chats raise the score" });
      await desktop.rpc("ui.click", { target: "key:dashboard.prompt" });
      await desktop.rpc("ui.key", { key: "Enter" });
      const titled = await waitUi(
        (snap) =>
          snap.screen === "Workbench" &&
          snap.creation.some((job) => job.mode === "create" && job.stage === "interpreting" && job.name === "Score Counter"),
        "fast title while interpreting",
        5000
      );
      assert(titled.texts.includes("Score Counter"), "the Workbench shows the generated title before interpretation finishes");
      const review = await waitUi(
        (snap) => snap.screen === "Workbench" && snap.creation.some((job) => job.mode === "create" && job.stage === "awaiting_contract"),
        "creation contract review",
        15000
      );
      assertA11y(review, "Creation review");
      const job = review.creation.find((item) => item.mode === "create");
      assert(job.items.length === 1 && job.items[0].text === PROMPT_ITEM, "the creation UI shows the interpreted behaviour");
      assert(review.texts.includes("Check what your goof will do"), "the creation UI renders the contract review");
      assert(!review.texts.includes("Continue review"), "review reuses the Workbench detail instead of a separate screen");
      await desktop.rpc("ui.click", { target: "Dashboard" });
      await waitUi((snap) => snap.screen === "Dashboard", "back to dashboard", 5000);
      await desktop.rpc("ui.click", { target: "Workbench" });
      const returned = await waitUi(
        (snap) => snap.screen === "Workbench" && snap.texts.includes("Check what your goof will do"),
        "workbench keeps the unfinished review",
        5000
      );
      assertA11y(returned, "Workbench");
      assert(
        returned.texts.includes("chats raise the score") && returned.texts.includes("Score Counter"),
        "the Workbench lists the generated goof name and shows the unfinished creation"
      );
      const namedJob = returned.creation.find((item) => item.id === job.id);
      assert(namedJob.name === "Score Counter", "the creation snapshot carries the generated name");
      assert(!returned.texts.includes("Add sentence"), "review does not ask the streamer to edit specification sentences");
      const feedbackKey = "creation.feedback." + job.id;
      await desktop.rpc("ui.setInput", { key: feedbackKey, value: "also make every cheer add five points" });
      await desktop.rpc("ui.click", { target: "Update goof" });
      const clarified = await waitUi(
        (snap) =>
          snap.creation.some((item) => item.id === job.id && item.revision === 1) &&
          snap.texts.includes("Should every cheer add five points, or only once per stream?"),
        "review clarification shown inline",
        15000
      );
      assertA11y(clarified, "Clarified review");
      assert(clarified.texts.includes("also make every cheer add five points"), "the review keeps what the streamer said");
      await waitUi(
        (snap) => !(snap.pending || []).includes("creation-feedback:" + job.id),
        "review feedback settled",
        5000
      );
      await desktop.rpc("ui.setInput", { key: feedbackKey, value: "every cheer should add five points" });
      await desktop.rpc("ui.click", { target: "Update goof" });
      const refined = await waitUi(
        (snap) =>
          snap.creation.some((item) => item.id === job.id && item.revision === 2) &&
          snap.texts.includes("I made every cheer add five points."),
        "review contract updated",
        15000
      );
      assertA11y(refined, "Refined review");
      const refinedJob = refined.creation.find((item) => item.id === job.id);
      assert(refinedJob.name === "Cheer Counter", "feedback can update the generated name");
      assert(
        refined.texts.includes("Cheer Counter") &&
          refined.texts.includes("When someone chats or cheers, the goof raises its score."),
        "the updated name and behaviour are shown as plain language"
      );
      await desktop.rpc("ui.click", { target: "Approve & build" });
      const done = await waitUi(
        (snap) => snap.screen === "Workbench" && snap.creation.some((item) => item.id === job.id && item.stage === "done"),
        "creation UI build done",
        45000
      );
      const doneJob = done.creation.find((item) => item.id === job.id);
      assert(doneJob.items[0].text === "When someone chats or cheers, the goof raises its score.", "approving builds the updated contract");
      assert(done.texts.includes("Your goof is ready"), "the creation UI shows the delivered goof");
      const namedManifest = JSON.parse(readFileSync(join(desktop.profile, "workspace", "goofs", "chats-raise-the-score", "goof.json"), "utf8"));
      assert(namedManifest.name === "Cheer Counter", "the built goof uses the regenerated name");
      const feedbackEvents = await desktop.rpc("creation.events", { jobId: job.id });
      assert(
        feedbackEvents.events.some((event) => event.kind === "contract_clarified") &&
          feedbackEvents.events.some((event) => event.kind === "contract_refined"),
        "review feedback and updates are traced"
      );
      assert(
        feedbackEvents.events.some(
          (event) => event.kind === "model_call" && event.payload.stage === "title"
        ),
        "the fast title call is traced before interpretation"
      );
      await desktop.rpc("ui.click", { target: "Open goof" });
      const studio = await waitUi(
        (snap) => snap.screen === "Goof Studio" && snap.focus.goofId === "chats-raise-the-score",
        "open created goof",
        15000
      );
      assert(studio.texts.includes("Ask for a change"), "the studio shows the change card");
      assert(
        !studio.texts.includes("A new panel version is ready") &&
          !studio.texts.includes("This goof includes a control panel"),
        "the created goof applies its control panel without a consent step"
      );
      const panel = await desktop.rpc("panel.compile", { goofId: "chats-raise-the-score" });
      assert(panel.status === "active" && panel.needsConsent === false, "the delivered control panel is active");
      await desktop.rpc("ui.click", { target: "Rename" });
      await waitUi((snap) => snap.texts.includes("Rename goof"), "rename goof form", 5000);
      await desktop.rpc("ui.setInput", { key: "studio.name", value: "Score Keeper" });
      await desktop.rpc("ui.click", { target: "Save name" });
      const renamed = await waitUi(
        (snap) => snap.goofs.some((goof) => goof.id === "chats-raise-the-score" && goof.name === "Score Keeper"),
        "goof renamed",
        10000
      );
      assert(renamed.texts.includes("Score Keeper"), "the studio header shows the new goof name");
      const renamedManifest = JSON.parse(readFileSync(join(desktop.profile, "workspace", "goofs", "chats-raise-the-score", "goof.json"), "utf8"));
      assert(renamedManifest.name === "Score Keeper", "renaming the goof updates goof.json");
      const invalidRename = await desktop.rpc("goofs.rename", { goofId: "chats-raise-the-score", name: "   " }).then(() => null, (error) => error);
      assert(invalidRename && invalidRename.code === "invalid_request", "a goof rename rejects an empty name");
      await desktop.rpc("ui.setInput", { key: "studio.change", value: "make each chat add two" });
      await desktop.rpc("ui.click", { target: "Send" });
      const revisionReview = await waitUi(
        (snap) => snap.creation.some((item) => item.mode === "revise" && item.stage === "awaiting_contract"),
        "revision contract review",
        15000
      );
      assertA11y(revisionReview, "Revision review");
      const revisionJob = revisionReview.creation.find((item) => item.mode === "revise");
      assert(revisionReview.texts.includes("Check the change"), "the studio shows the revision contract review");
      assert(revisionJob.items.find((item) => item.id === "item-1").text.includes("raises its score by two"), "the revision review shows the changed sentence");
      await desktop.rpc("ui.click", { target: "Approve change" });
      const revisionDone = await waitUi(
        (snap) => snap.creation.some((item) => item.id === revisionJob.id && item.stage === "done"),
        "revision UI done",
        45000
      );
      assert(revisionDone.texts.includes("The new version is ready"), "the studio shows the delivered revision");
      const goofDir = join(desktop.profile, "workspace", "goofs", "chats-raise-the-score");
      assert(readFileSync(join(goofDir, "logic.ts"), "utf8").includes("score + 2"), "the revision UI installs the updated logic");
      const revisionManifest = JSON.parse(readFileSync(join(goofDir, "goof.json"), "utf8"));
      assert(revisionManifest.name === "Score Keeper", "revising an existing goof keeps its user-visible name");
      await desktop.rpc("ui.setInput", { key: "studio.change", value: "how does it work?" });
      await desktop.rpc("ui.click", { target: "Send" });
      const answered = await waitUi(
        (snap) => snap.creation.some((item) => item.mode === "revise" && item.stage === "answered"),
        "answer-only revision",
        15000
      );
      assert(answered.texts.includes("Answered — nothing changed") && answered.texts.includes("Each chat adds two to the score."), "the studio shows the answer without a version");
    }
  );
}

export default async function run() {
  await caseInterpretAndEdits();
  await caseAcceptanceRetryFailure();
  await caseBuildRepairAndDeniedTestWrite();
  await caseValidationFeedbackAndMetrics();
  await caseIncompleteBuild();
  await caseStuck();
  await caseBudgetStop();
  await caseCancel();
  await caseRestartAwaitingAndInterrupted();
  await caseTargetRevision();
  await caseModelRetryAndLength();
  await caseNonRetryableFailure();
  await caseManualBingoControl();
  await caseCreationUi();
}

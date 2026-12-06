import assert from "node:assert/strict";
import { test } from "node:test";
import { BUNDLE_ENTRY, BUNDLE_TEST } from "@goofs/goof-sdk";
import type { ChatTurn, Problem, RunEvent, Scenario } from "@goofs/types";
import type { z } from "zod";
import { MAX_FOLLOW_UPS } from "../src/caps";
import type { BundleFiles, ChatRequest, Model, RunTests, StopReason } from "../src/ports";
import { scenarioTriageSchema } from "../src/schemas";
import { createSession, type Gate } from "../src/session";
import { registerIntegrations } from "../src/surface";
import { TWITCH_ABI } from "../../integrations/twitch/src/abi";

registerIntegrations([TWITCH_ABI]);

/** A bundle the real check passes: a counter with one case, named for the one approved sentence. */
const BUNDLE: BundleFiles = {
  "state.ts": "export interface State { count: number }\nexport const initialState: State = { count: 0 };",
  "controls.ts":
    'import type { ControlDescriptor } from "@goofs/goof-sdk";\n' +
    'export const controls: ControlDescriptor[] = [{ id: "up", kind: "button", label: "Up" }];',
  "capabilities.ts":
    'import type { GoofCapabilityManifest } from "@goofs/goof-sdk";\n' +
    "export const capabilities: GoofCapabilityManifest = [];",
  [BUNDLE_ENTRY]: `import type { GoofContext } from "@goofs/goof-sdk";
import type { State } from "./state";
export default function start(goof: GoofContext<State>) {
  goof.controls.on("up", () => void goof.state.publish({ count: goof.state.get().count + 1 }));
}`,
  [BUNDLE_TEST]: `import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";
export default [
  { name: "the counter starts at zero", async run(test) { test.assertEqual(test.state().count, 0); } },
] satisfies GoofTestCase<State>[];
`,
};

const APPROVED: Scenario[] = [{ text: "the counter starts at zero", outward: false }];
const USAGE = { provider: "test", model: "test-model", inputTokens: 10, outputTokens: 1 };
const FAILING: Problem[] = [
  { file: BUNDLE_TEST, line: 0, message: "the counter starts at zero: expected 0 to equal 1" },
];

/** What a turn says when its tool loop hit a ceiling rather than the model choosing to stop. */
const CUT_OFF = "I ran out of room to work before I finished, so that answer is cut short.";

/**
 * One scripted round: the tools the model calls, in order, then what it says. `stopped` is why the
 * loop ended when it was not the model's choice, and `throws` fails the round outright.
 */
type Round = {
  calls?: { name: string; args: unknown }[];
  says?: string;
  stopped?: StopReason;
  /** The round fails instead of answering. The function runs first, so it can stop the session. */
  throws?: () => Error;
};

function scripted(rounds: Round[]) {
  const requests: ChatRequest[] = [];
  const model: Model = {
    name: "test",
    model: "test-model",
    complete: () => {
      throw new Error("a session runs no stage of its own");
    },
    async chat(req) {
      requests.push({ ...req, messages: [...req.messages] });
      const round = rounds[requests.length - 1];
      if (round === undefined) throw new Error(`the script has no round ${requests.length}`);
      if (round.throws !== undefined) throw round.throws();
      for (const call of round.calls ?? []) {
        const tool = req.tools.find((candidate) => candidate.name === call.name);
        if (tool === undefined) throw new Error(`no tool called ${call.name}`);
        await tool.execute(call.args);
      }
      const text = round.says ?? "";
      return {
        messages: [{ role: "assistant", content: text }],
        text,
        usage: USAGE,
        stopped: round.stopped ?? "model",
        steps: 1,
      };
    },
  };
  return { model, requests };
}

type Answer = z.infer<typeof scenarioTriageSchema>;

/** The gate finds nothing wrong and nothing outward, unless the answer says otherwise. */
const gate = (answer: Partial<Answer> = {}): Gate => async () => ({
  object: { problems: [], outward: [], ...answer },
  usage: USAGE,
  attempts: 1,
});

function open(
  over: {
    rounds?: Round[];
    runTests?: RunTests;
    gate?: Gate;
    testsEditable?: boolean;
    history?: ChatTurn[];
    override?: boolean;
    /** The session's signal, so a test can stop the turn it started. */
    controller?: AbortController;
  } = {}
) {
  const script = scripted(over.rounds ?? [{ says: "Nothing to change." }]);
  const events: RunEvent[] = [];
  const controller = over.controller ?? new AbortController();
  const session = createSession(
    {
      model: script.model,
      runTests: over.runTests ?? (async () => []),
      example: { description: "a counter", files: {} },
    },
    over.gate ?? gate()
  )({
    files: { ...BUNDLE },
    description: "a counter that goes up",
    platforms: [],
    scenarios: APPROVED,
    history: over.history,
    testsEditable: over.testsEditable ?? true,
    override: over.override,
    signal: controller.signal,
    emit: (event) => events.push(event),
  });
  return { session, events, requests: script.requests, controller };
}

/** What a round was asked to act on: the last message it was sent. */
const lastMessage = (request: ChatRequest): string => {
  const content = request.messages.at(-1)?.content;
  return typeof content === "string" ? content : "";
};

test("a session starts cold: the visible chat as plain turns, then one message carrying the files", async () => {
  const { session, requests } = open({
    history: [
      { role: "streamer", text: "make it louder", at: 1 },
      { role: "model", text: "It is louder.", at: 2 },
    ],
    rounds: [{ says: "Because zero is the start." }, { says: "Still zero." }],
  });
  await session.say("why does it start at zero?");
  await session.say("and after a restart?");

  const messages = requests[0].messages;
  assert.deepEqual(messages.slice(0, 2), [
    { role: "user", content: "make it louder" },
    { role: "assistant", content: "It is louder." },
  ]);
  assert.equal(messages[2].role, "user");
  const cold = lastMessage(requests[0]);
  assert.match(cold, /goof\.controls\.on/, "the files are inlined, so the model can edit without reading");
  assert.match(cold, /the counter starts at zero/);
  assert.match(cold, /why does it start at zero\?/);

  // The next turn carries what the last one said, as plain text and without its tool calls.
  assert.deepEqual(requests[1].messages.slice(2, 4), [
    { role: "user", content: "why does it start at zero?" },
    { role: "assistant", content: "Because zero is the start." },
  ]);
});

test("a question that calls no tools changes nothing and adds no sentence", async () => {
  const { session, events, requests } = open();
  const result = await session.say("why does it start at zero?");

  assert.ok(result.outcome === "ok");
  assert.equal(result.changed, false);
  assert.equal(result.reply, "Nothing to change.");
  assert.deepEqual(result.scenarios, APPROVED);
  assert.deepEqual(session.files(), BUNDLE);
  assert.equal(requests.length, 1);
  assert.deepEqual(events, [
    { kind: "message", role: "streamer", text: "why does it start at zero?" },
    { kind: "turn", turn: 1, status: "started" },
    { kind: "message", role: "model", text: "Nothing to change." },
    { kind: "turn", turn: 1, status: "ok", usage: USAGE },
  ]);
});

test("a change that passes first time appends the sentence with the gate's verdict on it", async () => {
  const { session, requests } = open({
    rounds: [
      {
        calls: [{ name: "edit_file", args: { path: BUNDLE_ENTRY, oldText: "count + 1", newText: "count + 2" } }],
        says: "It goes up by two now.",
      },
    ],
    gate: gate({ outward: [1] }),
  });
  const result = await session.say("it should go up by two");

  assert.ok(result.outcome === "ok");
  assert.equal(result.changed, true);
  assert.deepEqual(result.scenarios, [...APPROVED, { text: "it should go up by two", outward: true }]);
  assert.match(session.files()[BUNDLE_ENTRY], /count \+ 2/);
  assert.equal(requests.length, 1, "a clean turn spends one round");
});

test("a change that fails its checks is told what is wrong, and fixed on the follow-up", async () => {
  const broken = BUNDLE[BUNDLE_ENTRY].replace("export default", 'const wrong: number = "no";\nexport default');
  const { session, events, requests } = open({
    rounds: [
      { calls: [{ name: "write_file", args: { path: BUNDLE_ENTRY, contents: broken } }], says: "Done." },
      {
        calls: [{ name: "write_file", args: { path: BUNDLE_ENTRY, contents: BUNDLE[BUNDLE_ENTRY] } }],
        says: "Fixed the type.",
      },
    ],
  });
  const result = await session.say("make it louder");

  assert.ok(result.outcome === "ok");
  assert.equal(result.reply, "Fixed the type.");
  assert.deepEqual(result.usage, { ...USAGE, inputTokens: 20, outputTokens: 2 }, "both rounds are billed to the turn");
  assert.match(lastMessage(requests[1]), /not assignable to type 'number'/);
  const rows = events.filter((event) => event.kind === "problems");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "checks");
});

test("two rounds with the same problems are stuck, and a stuck turn names no sentence", async () => {
  const { session, requests } = open({
    testsEditable: false,
    runTests: async () => FAILING,
    rounds: [{ says: "I changed it." }, { says: "I changed it again." }],
  });
  const result = await session.say("make it start at one");

  assert.ok(result.outcome === "failed");
  assert.equal(result.stuck, true);
  assert.deepEqual(result.failingScenarios, []);
  assert.deepEqual(result.problems, FAILING);
  assert.equal(requests.length, 2, "stuck ends the turn rather than spending the rest of the budget");
});

test("a turn that runs out of follow-ups fails, and names the sentence whose case failed", async () => {
  let attempt = 0;
  const { session, requests } = open({
    testsEditable: false,
    // A different failure every round: no progress, but not the same problems either.
    runTests: async () => [
      { file: BUNDLE_TEST, line: 0, message: `the counter starts at zero: expected 0 to equal ${++attempt}` },
    ],
    rounds: Array.from({ length: MAX_FOLLOW_UPS + 1 }, (_, round) => ({ says: `round ${round}` })),
  });
  const result = await session.say("make it start at one");

  assert.ok(result.outcome === "failed");
  assert.equal(result.stuck, false);
  assert.deepEqual(result.failingScenarios, ["the counter starts at zero"]);
  assert.equal(requests.length, MAX_FOLLOW_UPS + 1);
});

test("the gate refuses before any work: a policy refusal is final, a missing capability is not", async () => {
  const answers: Answer[] = [
    { problems: [{ index: 1, verdict: "will_not_build", reason: "Not that.", missing: "" }], outward: [] },
    { problems: [{ index: 1, verdict: "cannot_build", reason: "No viewer count.", missing: "viewer count" }], outward: [] },
  ];
  let asked = 0;
  const { session, events, requests } = open({
    rounds: [],
    gate: async () => ({ object: answers[asked++], usage: USAGE, attempts: 1 }),
  });

  assert.deepEqual(await session.say("do the bad thing"), {
    outcome: "refused",
    reason: "Not that.",
    overridable: false,
    usage: USAGE,
  });
  assert.deepEqual(await session.say("show the viewer count"), {
    outcome: "refused",
    reason: "No viewer count.",
    overridable: true,
    missing: "viewer count",
    usage: USAGE,
  });
  assert.equal(requests.length, 0, "a refusal costs no turn");
  assert.deepEqual(events, [
    { kind: "message", role: "streamer", text: "do the bad thing" },
    { kind: "message", role: "streamer", text: "show the viewer count" },
  ]);
});

test("do it anyway answers a refusal and nothing else: the gate still runs, and its answer stands", async () => {
  let asked = 0;
  const { session } = open({
    override: true,
    rounds: [
      {
        calls: [{ name: "edit_file", args: { path: BUNDLE_ENTRY, oldText: "count + 1", newText: "count + 2" } }],
        says: "It shows the viewer count now.",
      },
    ],
    gate: async () => {
      asked += 1;
      return {
        object: {
          problems: [{ index: 1, verdict: "cannot_build", reason: "No viewer count.", missing: "viewer count" }],
          outward: [1],
        },
        usage: USAGE,
        attempts: 1,
      };
    },
  });
  const result = await session.say("show the viewer count");

  assert.equal(asked, 1, "the gate still runs: its answer is what the turn is allowed to do");
  assert.ok(result.outcome === "ok");
  assert.equal(result.changed, true);
  // The refusal is ignored, but the sentence keeps the licence the gate gave it: whether it posts
  // in the streamer's chat is what `chat:send` is checked against.
  assert.deepEqual(result.scenarios, [...APPROVED, { text: "show the viewer count", outward: true }]);
});

test("in repair mode the model cannot reach the test file, so it fixes the code instead", async () => {
  const { session } = open({
    testsEditable: false,
    runTests: async (files) => (files[BUNDLE_ENTRY].includes("count + 2") ? [] : FAILING),
    rounds: [
      {
        calls: [
          { name: "write_file", args: { path: BUNDLE_TEST, contents: "export default [];" } },
          { name: "edit_file", args: { path: BUNDLE_ENTRY, oldText: "count + 1", newText: "count + 2" } },
        ],
        says: "Fixed the code the test was complaining about.",
      },
    ],
  });
  const result = await session.say("the test fails");

  assert.ok(result.outcome === "ok");
  assert.equal(session.files()[BUNDLE_TEST], BUNDLE[BUNDLE_TEST], "the assertion came back untouched");
});

test("a repair turn is not a conversation: no gate, no sentence, no chat, and the text is the message", async () => {
  let asked = 0;
  const { session, events, requests } = open({
    testsEditable: false,
    runTests: async (files) => (files[BUNDLE_ENTRY].includes("count + 2") ? [] : FAILING),
    rounds: [
      {
        calls: [{ name: "edit_file", args: { path: BUNDLE_ENTRY, oldText: "count + 1", newText: "count + 2" } }],
        says: "Fixed the code the test was complaining about.",
      },
    ],
    gate: async () => {
      asked += 1;
      return { object: { problems: [], outward: [] }, usage: USAGE, attempts: 1 };
    },
  });
  const result = await session.say("the test fails");

  assert.equal(asked, 0, "a repair turn is the harness repairing its own build, so it is not gated");
  assert.ok(result.outcome === "ok");
  assert.equal(result.changed, true);
  assert.deepEqual(result.scenarios, APPROVED, "a repair turn approves no sentence");
  assert.deepEqual(events.filter((event) => event.kind === "message"), [], "the streamer is shown nothing");
  assert.deepEqual(
    requests[0].messages,
    [{ role: "user", content: "the test fails" }],
    "the repair prompt is the whole first message: no files and no sentences inlined"
  );
});

test("a turn that ran out of room says so, and an empty answer becomes that one line", async () => {
  const steps = open({ rounds: [{ says: "It goes up by two.", stopped: "steps" }] });
  const budget = open({ rounds: [{ says: "It goes up by two.", stopped: "budget" }] });
  const nothing = open({ rounds: [{ stopped: "budget" }] });

  const said = await steps.session.say("it should go up by two");
  const also = await budget.session.say("it should go up by two");
  const empty = await nothing.session.say("it should go up by two");

  assert.ok(said.outcome === "ok");
  assert.equal(said.reply, `It goes up by two.\n\n${CUT_OFF}`);
  assert.ok(also.outcome === "ok");
  assert.equal(also.reply, `It goes up by two.\n\n${CUT_OFF}`);
  assert.ok(empty.outcome === "ok");
  assert.equal(empty.reply, CUT_OFF, "nothing said, so the line about being cut short is all there is");
});

test("a turn cut short is still verified: a failing test fails it, cut-off line and all", async () => {
  const { session } = open({
    runTests: async () => FAILING,
    rounds: [
      { says: "I changed it.", stopped: "budget" },
      { says: "I changed it again.", stopped: "budget" },
    ],
  });
  const result = await session.say("make it start at one");

  assert.ok(result.outcome === "failed");
  assert.deepEqual(result.problems, FAILING);
  assert.match(result.reply, /I ran out of room to work before I finished/);
});

test("a turn that never finished closes its row: cancelled when it was stopped, failed otherwise", async () => {
  const controller = new AbortController();
  const cancelled = open({
    controller,
    rounds: [
      {
        throws: () => {
          controller.abort();
          return new Error("the model gave up");
        },
      },
    ],
  });
  const failed = open({ rounds: [{ throws: () => new Error("the model gave up") }] });

  await assert.rejects(cancelled.session.say("stop it"), /the model gave up/);
  await assert.rejects(failed.session.say("stop it"), /the model gave up/);

  assert.deepEqual(cancelled.events.at(-1), { kind: "turn", turn: 1, status: "cancelled" });
  assert.deepEqual(failed.events.at(-1), { kind: "turn", turn: 1, status: "failed" });
});

test("a chat turn may not rewrite the case for a sentence nobody changed", async () => {
  const weaken = {
    name: "edit_file",
    args: { path: BUNDLE_TEST, oldText: "test.state().count, 0", newText: "test.state().count, 5" },
  };
  const { session, requests } = open({
    rounds: [{ calls: [weaken], says: "Loosened it." }, { says: "Loosened it again." }],
  });
  const result = await session.say("make it start at five");

  assert.ok(result.outcome === "failed");
  assert.equal(result.problems.length, 1);
  assert.equal(result.problems[0].file, BUNDLE_TEST);
  assert.match(result.problems[0].message, /The case for "the counter starts at zero" was rewritten/);
  assert.equal(requests.length, 2, "the turn ends once the same rewrite comes back");
});

test("a turn that renames an approved case is told which sentence lost it", async () => {
  const rename = {
    name: "edit_file",
    args: {
      path: BUNDLE_TEST,
      oldText: 'name: "the counter starts at zero"',
      newText: 'name: "the counter starts at five"',
    },
  };
  const { session } = open({ rounds: [{ calls: [rename], says: "Renamed it." }, { says: "Renamed it again." }] });
  const result = await session.say("make it start at five");

  assert.ok(result.outcome === "failed");
  assert.match(result.problems[0].message, /No case named "the counter starts at zero"/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import type { z } from "zod";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import type { BuildInput, Harness, HarnessDeps, SessionInput, TurnResult } from "../src/api";
import { createBuild, createChangelog } from "../src/build";
import type { CompleteRequest, Model, Problem, RunEvent, RunTests, Scenario, SubmittedScenario, Usage } from "../src/ports";
import { bundleAnswerToFiles, bundleSchema, changelogSchema, scenarioTriageSchema } from "../src/schemas";
import { scenariosSchema, testsSchema, triageSchema } from "../src/schemas";
import { registerIntegrations } from "../src/surface";
import { TWITCH_ABI } from "../../integrations/twitch/src/abi";

registerIntegrations([TWITCH_ABI]);

const approved: Scenario[] = [{ text: "the counter starts at zero", outward: false }];
const submitted: SubmittedScenario[] = approved.map((scenario) => ({ ...scenario, edited: false }));

const tests = `import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";
export default [
  { name: "the counter starts at zero", async run(test) { test.assertEqual(test.state().count, 0); } },
] satisfies GoofTestCase<State>[];
`;

const bundle = {
  name: "Counter",
  summary: "It counts.",
  state: `export interface State { count: number }
export const initialState: State = { count: 0 };`,
  controls: `import type { ControlDescriptor } from "@goofs/goof-sdk";
export const controls: ControlDescriptor[] = [];`,
  logic: `import type { GoofContext } from "@goofs/goof-sdk";
import type { State } from "./state";
export default function start(goof: GoofContext<State>) {
  goof.state.publish({ count: goof.state.get().count + 1 });
}`,
  capabilities: `import type { GoofCapabilityManifest } from "@goofs/goof-sdk";
export const capabilities: GoofCapabilityManifest = [];`,
  view: "",
  caveats: ["  It never counts backwards.  "],
};
const files = bundleAnswerToFiles(bundle, tests);

const BUILD = { verdict: "build", reason: "fine", missing: "", dropped: "", buildable: "" };
const usage = (outputTokens: number): Usage => ({ provider: "test", model: "scripted", inputTokens: 10, outputTokens });
const repaired = (outputTokens = 2): TurnResult =>
  ({ outcome: "ok", changed: true, files, scenarios: approved, reply: "fixed it", usage: usage(outputTokens) });

/** A model that answers each stage from a script keyed by the schema it was asked for. */
function scripted(script: [z.ZodTypeAny, unknown[]][]): Model {
  const queues = new Map(script);
  return {
    name: "test",
    model: "scripted",
    async complete<S extends z.ZodTypeAny>(req: CompleteRequest<S>) {
      const object = queues.get(req.schema)?.shift();
      if (object === undefined) throw new Error("the script has no answer for this stage");
      return { object: object as z.infer<S>, usage: usage(1) };
    },
    chat: () => {
      throw new Error("a build makes no chat call");
    },
  };
}

/** The two code stages, scripted: what the tests call answers with, and what the bundle call answers. */
const codeStages = (bundleAnswer: unknown = bundle, testsAnswers: unknown[] = [{ tests }]): Model =>
  scripted([[testsSchema, testsAnswers], [bundleSchema, [bundleAnswer]]]);

/** A repair session that answers from a script and keeps what it was handed. */
function repair(turn: TurnResult) {
  const opened: SessionInput[] = [];
  const said: string[] = [];
  const open: Harness["open"] = (input) => {
    opened.push(input);
    return { say: async (text) => { said.push(text); return turn; }, files: () => input.files };
  };
  return { open, opened, said };
}

const deps = (model: Model, runTests: RunTests = async () => []): HarnessDeps => ({
  model,
  runTests,
  example: { description: "a counter", files: { "state.ts": "export const initialState = { count: 0 };" } },
});

/** The run's stream, one string per event: what happened, without the payloads. */
const trace = (events: RunEvent[]): string[] =>
  events.map((event) => (event.kind === "stage" ? `${event.stage}:${event.status}` : event.kind));

/** Stands in for unit G's session on the runs that are not supposed to need one. */
const noRepair: Harness["open"] = () => {
  throw new Error("this build was not expected to need a repair session");
};

async function build(
  model: Model,
  over: Partial<BuildInput> = {},
  ports: { runTests?: RunTests; open?: Harness["open"] } = {}
) {
  const events: RunEvent[] = [];
  const result = await createBuild(deps(model, ports.runTests), ports.open ?? noRepair)({
    description: "count the viewers",
    platforms: [],
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    ...over,
  });
  return { result, events, seen: trace(events) };
}

test("a description is judged, then drafted into sentences for the streamer to approve", async () => {
  const drafted = {
    scenarios: [
      { text: " The counter starts at zero ", outward: false },
      { text: "the counter starts at zero", outward: false },
    ],
  };
  const { result, seen } = await build(scripted([[triageSchema, [BUILD]], [scenariosSchema, [drafted]]]));

  assert.ok(result.outcome === "scenarios");
  assert.deepEqual(result.scenarios, [{ text: "The counter starts at zero", outward: false }]);
  assert.deepEqual(seen, ["triage:started", "triage:ok", "scenarios:started", "scenarios:ok"]);
});

test("a refusal blocks the build; a partial yes stops it rather than quietly building the narrower goof", async () => {
  const refused = { verdict: "cannot_build", reason: "no", missing: "a webcam", dropped: "", buildable: "" };
  const cannot = await build(scripted([[triageSchema, [refused]]]));
  assert.ok(cannot.result.outcome === "blocked");
  assert.deepEqual(cannot.result.report, { outcome: "cannot_build", reason: "no", missing: "a webcam", overridable: true });
  assert.deepEqual(cannot.seen, ["triage:started", "triage:ok"]);

  const partial = { verdict: "build", reason: "mostly", missing: "", dropped: "only ten can watch", buildable: "read messages aloud" };
  const narrower = await build(scripted([[triageSchema, [partial]]]));
  assert.ok(narrower.result.outcome === "blocked");
  assert.equal(narrower.result.report.outcome, "partial");
  assert.deepEqual(narrower.seen, ["triage:started", "triage:ok"], "nothing is drafted behind a partial yes");
});

test("override skips the gate", async () => {
  const drafted = { scenarios: [{ text: "The counter starts at zero", outward: false }] };
  const { result, seen } = await build(scripted([[scenariosSchema, [drafted]]]), { override: true });

  assert.equal(result.outcome, "scenarios");
  assert.deepEqual(seen, ["triage:skipped", "scenarios:started", "scenarios:ok"]);
});

test("an empty draft is a failure with no files, not a screen to approve", async () => {
  const nothing = { scenarios: [{ text: "   ", outward: false }] };
  const { result, seen } = await build(scripted([[triageSchema, [BUILD]], [scenariosSchema, [nothing]]]));

  assert.ok(result.outcome === "failed");
  assert.deepEqual([result.files, result.problems.length, result.stuck, result.failingScenarios], [{}, 1, false, []]);
  assert.deepEqual(seen, ["triage:started", "triage:ok", "scenarios:started", "scenarios:ok"]);
});

test("an edited sentence is re-judged, and the verdict lands on it", async () => {
  const edited: SubmittedScenario[] = [
    { text: "the counter starts at zero", outward: false, edited: false },
    { text: "it says hello in chat", outward: false, edited: true },
  ];
  const judged = {
    problems: [{ index: 1, verdict: "cannot_build", reason: "no chat here", missing: "chat:send" }],
    outward: [1],
  };
  const { result, seen } = await build(scripted([[scenarioTriageSchema, [judged]]]), { scenarios: edited });

  assert.ok(result.outcome === "scenarios");
  assert.deepEqual(result.scenarios[1], { text: "it says hello in chat", outward: true });
  assert.deepEqual(result.problems, [{ index: 1, reason: "no chat here", missing: "chat:send" }]);
  assert.deepEqual(seen, ["triage-scenarios:started", "triage-scenarios:ok"]);
});

test("a sentence refused on policy ends the build, and is not overridable", async () => {
  const judged = { problems: [{ index: 0, verdict: "will_not_build", reason: "not that", missing: "" }], outward: [] };
  const { result } = await build(scripted([[scenarioTriageSchema, [judged]]]), {
    scenarios: [{ text: "slur a viewer", outward: false, edited: true }],
  });

  assert.ok(result.outcome === "blocked");
  assert.deepEqual(result.report, { outcome: "will_not_build", reason: "not that", overridable: false });
});

test("tests, then bundle: a clean check is a built goof, with the test file injected", async () => {
  const answers = [{ tests: "export default [];" }, { tests: "```ts\n" + tests + "```" }];
  const { result, seen } = await build(codeStages(bundle, answers), { scenarios: submitted });

  assert.ok(result.outcome === "built");
  assert.deepEqual(seen, ["triage-scenarios:skipped", "tests:started", "retry", "tests:ok", "bundle:started", "bundle:ok"]);
  assert.equal(result.files[BUNDLE_TEST], tests.trim(), "the file the bundle call has no field to answer with");
  assert.deepEqual([result.name, result.summary, result.caveats], ["Counter", "It counts.", ["It never counts backwards."]]);
  assert.deepEqual(result.scenarios, approved);
  assert.equal(result.usage.outputTokens, 3, "both asks for the tests, and the bundle");
});

test("what the second ask did not fix is reported, and the build goes on", async () => {
  const misnamed = tests.replace("the counter starts at zero", "the counter begins at zero");
  const answers = [{ tests: "export default [];" }, { tests: misnamed }];
  const { result, seen } = await build(codeStages(bundle, answers), { scenarios: submitted });

  assert.ok(result.outcome === "built");
  const expected = ["triage-scenarios:skipped", "tests:started", "retry", "tests:ok", "problems", "bundle:started", "bundle:ok"];
  assert.deepEqual(seen, expected);
});

test("a bundle that fails its checks is repaired by the session, and what the session leaves is the bundle", async () => {
  const broken = { ...bundle, logic: bundle.logic.replace("get().count + 1", "get().total + 1") };
  const session = repair(repaired(5));
  const { result, seen } = await build(codeStages(broken), { scenarios: submitted }, { open: session.open });

  assert.ok(result.outcome === "built");
  assert.deepEqual(seen, ["triage-scenarios:skipped", "tests:started", "tests:ok", "bundle:started", "bundle:ok", "problems"]);
  assert.equal(session.opened[0].testsEditable, false, "a failing test cannot be talked out of its assertion");
  assert.match(session.said[0], /logic\.ts:\d+: /, "the repair message carries the problems");
  assert.deepEqual(result.files, files);
  assert.equal(result.usage.outputTokens, 7, "two stages and the session");
});

test("a failing test goes to the repair round, and a repair that does not fix it names the sentence — unless it is stuck", async () => {
  const failures: Problem[] = [{ file: BUNDLE_TEST, line: 0, message: "the counter starts at zero: expected 0, got 1" }];
  const ports = { runTests: async () => failures };
  const session = repair(repaired());
  const fixed = await build(codeStages(), { scenarios: submitted }, { ...ports, open: session.open });

  assert.ok(fixed.result.outcome === "built");
  assert.deepEqual(fixed.events.at(-1), { kind: "problems", source: "tests", problems: failures });
  assert.match(session.said[0], /the counter starts at zero: expected 0, got 1/);

  const failed: TurnResult = { outcome: "failed", files, problems: failures, stuck: false, failingScenarios: [], reply: "", usage: usage(2) };
  const named = await build(codeStages(), { scenarios: submitted }, { ...ports, open: repair(failed).open });
  assert.ok(named.result.outcome === "failed");
  assert.deepEqual([named.result.stuck, named.result.failingScenarios], [false, ["the counter starts at zero"]]);

  const stuck: TurnResult = { ...failed, stuck: true, failingScenarios: ["the counter starts at zero"] };
  const givenUp = await build(codeStages(), { scenarios: submitted }, { ...ports, open: repair(stuck).open });
  assert.ok(givenUp.result.outcome === "failed");
  assert.deepEqual([givenUp.result.stuck, givenUp.result.failingScenarios, givenUp.result.problems], [true, [], failures]);
});

test("the changelog is the model's lines, trimmed and capped", async () => {
  const model = scripted([[changelogSchema, [{ lines: [" one ", "", "two", "three", "four"] }]]]);
  const { lines, usage: billed } = await createChangelog(deps(model))({
    scenarios: approved,
    feedback: "make it louder",
    reply: "added a louder button",
    signal: new AbortController().signal,
    emit: () => {},
  });

  assert.deepEqual(lines, ["one", "two", "three"]);
  assert.equal(billed.outputTokens, 1);
});

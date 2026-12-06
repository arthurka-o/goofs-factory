import { test } from "node:test";
import assert from "node:assert/strict";
import { BUNDLE_TEST, BUNDLE_VIEW } from "@goofs/goof-sdk";
import {
  MAX_SCENARIOS,
  bundleAnswerToFiles,
  missingScenarioCases,
  normalizeCaveats,
  normalizeChangelog,
  normalizeScenarioTriage,
  normalizeScenarios,
  normalizeTriage,
  stripFence,
  triageReport,
} from "../src/schemas";
import { failingScenarioNames, formatProblems, rewrittenCases } from "../src/problems";
import { addUsage } from "../src/ports";

const triage = (over: Partial<Parameters<typeof normalizeTriage>[0]> = {}) => ({
  verdict: "build" as const,
  reason: "Fine.",
  missing: "",
  dropped: "",
  buildable: "",
  ...over,
});

test("a refusal that names nothing is not a refusal", () => {
  assert.equal(normalizeTriage(triage({ verdict: "cannot_build", missing: "  " })).verdict, "build");
  assert.equal(normalizeTriage(triage({ verdict: "will_not_build", reason: " " })).verdict, "build");
});

test("a refusal that names something stands, and carries only what it named", () => {
  const verdict = normalizeTriage(
    triage({ verdict: "cannot_build", reason: " No viewer count. ", missing: " viewer count ", dropped: "x", buildable: "y" })
  );
  assert.deepEqual(verdict, { verdict: "cannot_build", reason: "No viewer count.", missing: "viewer count" });
});

test("a partial yes needs both halves", () => {
  assert.deepEqual(normalizeTriage(triage({ dropped: "the weather", buildable: "" })), {
    verdict: "build",
    reason: "Fine.",
  });
  assert.deepEqual(normalizeTriage(triage({ dropped: " the weather ", buildable: " a counter " })), {
    verdict: "build",
    reason: "Fine.",
    dropped: "the weather",
    buildable: "a counter",
  });
});

test("the report says what the screen has to say", () => {
  assert.equal(triageReport({ verdict: "build", reason: "Fine." }), undefined);
  assert.deepEqual(triageReport({ verdict: "cannot_build", reason: "No.", missing: "viewer count" }), {
    outcome: "cannot_build",
    reason: "No.",
    missing: "viewer count",
    overridable: true,
  });
  assert.equal(triageReport({ verdict: "will_not_build", reason: "No." })?.overridable, false);
  assert.equal(
    triageReport({ verdict: "build", reason: "Mostly.", dropped: "x", buildable: "y" })?.outcome,
    "partial"
  );
});

test("scenarios are trimmed, de-duplicated and capped", () => {
  const list = Array.from({ length: MAX_SCENARIOS + 3 }, (_, i) => ({ text: `Sentence ${i}`, outward: false }));
  const kept = normalizeScenarios([
    { text: "  First  ", outward: true },
    { text: "first", outward: false },
    { text: "   ", outward: true },
    ...list,
  ]);
  assert.equal(kept.length, MAX_SCENARIOS);
  assert.deepEqual(kept[0], { text: "First", outward: true });
  assert.deepEqual(normalizeScenarios([]), []);
});

test("a verdict on a sentence nobody submitted is dropped", () => {
  const scenarios = [
    { text: "one", outward: false },
    { text: "two", outward: false },
  ];
  const result = normalizeScenarioTriage(
    {
      problems: [
        { index: 0, verdict: "cannot_build", reason: "no", missing: "viewer count" },
        { index: 1, verdict: "cannot_build", reason: "no", missing: "viewer count" },
        { index: 7, verdict: "cannot_build", reason: "no", missing: "viewer count" },
        { index: 0, verdict: "cannot_build", reason: "no", missing: "" },
      ],
      outward: [1],
    },
    scenarios,
    [0]
  );
  assert.deepEqual(result.problems, [{ index: 0, reason: "no", missing: "viewer count" }]);
  assert.deepEqual([...result.reclassified], [[0, false]]);
  assert.equal(result.refusal, undefined);
});

test("a policy refusal ends the run and parks nothing", () => {
  const result = normalizeScenarioTriage(
    {
      problems: [
        { index: 0, verdict: "cannot_build", reason: "no", missing: "viewer count" },
        { index: 1, verdict: "will_not_build", reason: "Not this.", missing: "" },
      ],
      outward: [],
    },
    [{ text: "one", outward: false }, { text: "two", outward: false }],
    [0, 1]
  );
  assert.deepEqual(result.problems, []);
  assert.equal(result.refusal, "Not this.");
});

test("an answer's files: fences stripped, empty view dropped, tests injected verbatim", () => {
  const files = bundleAnswerToFiles(
    {
      name: "Counter",
      summary: "Counts.",
      state: "export default {};",
      controls: "```ts\nexport default [];\n```",
      logic: "export default {};",
      capabilities: "export default [];",
      view: "",
      caveats: [],
    },
    "export const cases = [];"
  );
  assert.deepEqual(Object.keys(files).sort(), ["capabilities.ts", "controls.ts", "logic.test.ts", "logic.ts", "state.ts"]);
  assert.equal(files["controls.ts"], "export default [];");
  assert.equal(files[BUNDLE_TEST], "export const cases = [];");
  assert.equal(BUNDLE_VIEW in files, false);
  assert.equal(stripFence("```tsx\n<div />\n```"), "<div />");
});

test("caveats and changelog lines are trimmed, and a changelog is at most three lines", () => {
  assert.deepEqual(normalizeCaveats([" a ", "", "b"]), ["a", "b"]);
  assert.deepEqual(normalizeChangelog([" a ", "", "b", "c", "d"]), ["a", "b", "c"]);
});

test("a sentence with no case named after it is reported, across line breaks", () => {
  const tests = `test("Rerolling before anyone\n  has joined does nothing", () => {});`;
  const scenarios = [
    { text: "Rerolling before anyone has joined does nothing", outward: false },
    { text: "The winner is announced in chat", outward: true },
  ];
  assert.deepEqual(missingScenarioCases(tests, scenarios), [scenarios[1]]);
});

test("problems are shown as file:line, capped, with the remainder counted", () => {
  const problems = Array.from({ length: 30 }, (_, i) => ({ file: "logic.ts", line: i + 1, message: `e${i}` }));
  const shown = formatProblems(problems);
  assert.equal(shown.length, 26);
  assert.equal(shown[0], "logic.ts:1: e0");
  assert.match(shown[25], /and 5 more/);
  assert.equal(formatProblems([{ file: "state.ts", line: 0, message: "missing" }])[0], "state.ts: missing");
});

test("only a failed case named for an approved sentence is a failing scenario", () => {
  const scenarios = [{ text: "The board clears on Reset", outward: false }];
  const problems = [
    { file: BUNDLE_TEST, line: 0, message: "The board clears on Reset: expected 0 to equal 1" },
    { file: BUNDLE_TEST, line: 0, message: "Some other case: boom" },
    { file: BUNDLE_TEST, line: 12, message: "The board clears on Reset: boom" },
    { file: "logic.ts", line: 0, message: "The board clears on Reset: boom" },
  ];
  assert.deepEqual(failingScenarioNames(problems, scenarios), ["The board clears on Reset"]);
});

test("a case whose sentence did not change has to come back identical", () => {
  const previous = `const tests: GoofTestCase[] = [
  { name: "the counter starts at zero", async run(test) { test.assertEqual(test.state().count, 0); } },
  { name: "the counter goes up on press", async run(test) { await test.press("up"); test.assertEqual(test.state().count, 1); } },
];`;
  const scenarios = [
    { text: "the counter starts at zero", outward: false },
    { text: "the counter goes up on press", outward: false },
    { text: "a sentence the streamer just sent", outward: false },
  ];

  const weakened = previous.replace("test.state().count, 0", "test.state().count, 5");
  assert.deepEqual(rewrittenCases(previous, weakened, scenarios), ["the counter starts at zero"]);

  // Reformatting is not rewriting, and a dropped case is the name check's business, not this one's.
  assert.deepEqual(rewrittenCases(previous, previous.replace(/, /g, ",\n  "), scenarios), []);
  const dropped = previous.replace(/ {2}\{ name: "the counter goes up[\s\S]*?\},\n/, "");
  assert.deepEqual(rewrittenCases(previous, dropped, scenarios), []);
});

test("usage adds up, and a field nobody reported stays unreported", () => {
  const a = { provider: "p", model: "m", inputTokens: 10, outputTokens: 5, cachedInputTokens: 8, latencyMs: 100 };
  const b = { provider: "p", model: "m", inputTokens: 2, outputTokens: 1, reasoningTokens: 1 };
  assert.deepEqual(addUsage(a, [b]), {
    provider: "p",
    model: "m",
    inputTokens: 12,
    outputTokens: 6,
    cachedInputTokens: 8,
    reasoningTokens: 1,
    latencyMs: 100,
  });
  assert.deepEqual(addUsage(b, [b]), {
    provider: "p",
    model: "m",
    inputTokens: 4,
    outputTokens: 2,
    reasoningTokens: 2,
  });
});

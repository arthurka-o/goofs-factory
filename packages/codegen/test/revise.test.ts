import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { z } from "zod";
import { MockLanguageModelV4 } from "ai/test";
import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  LlmObjectCompletion,
  LlmProvider,
} from "@goofs/llm";
import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { reviseGoof } from "../src/pipeline";
import {
  editAnswerSchema,
  MAX_BUNDLE_OUTPUT_TOKENS,
  MAX_EDIT_OUTPUT_TOKENS,
} from "../src/generate";
import { answerAgainFor } from "../src/retry";
import type { CodegenTool } from "../src/tools";
import {
  buildEditRevisePrompt,
  buildRevisePrompt,
  buildReviseTestsPrompt,
  type WorkedExample,
} from "../src/prompt";
import type { ValidationProblem } from "../src/validate";
import { readBundle } from "./bundles";

/**
 * Step 13 against a scripted provider — the same idea as `pipeline.test.ts`: the loop is what
 * has to keep working for free, and "does a revision start from the running bundle and only
 * repair-round after that" is a deterministic question.
 */

const spotlight = readBundle("spotlight");
const example: WorkedExample = {
  description: "A randomly chosen viewer gets their name on stream and their messages spoken.",
  files: spotlight,
};

const PREVIOUS: Scenario[] = [
  { text: "A viewer who typed !play can be picked at random.", outward: false },
  { text: "The picked viewer's name shows on the overlay.", outward: false },
];
const AMENDED: Scenario[] = [
  ...PREVIOUS,
  { text: "The picked viewer's messages are spoken aloud in a voice.", outward: false },
];

const REVISED_TESTS = spotlight[BUNDLE_TEST].trim();

function answerFor(files: GoofBundleFiles) {
  return {
    name: "Viewer Spotlight",
    summary: "One viewer at a time gets the mic.",
    state: files["state.ts"],
    controls: files["controls.ts"],
    logic: files["logic.ts"],
    capabilities: files["capabilities.ts"],
    view: files["view.tsx"] ?? "",
    caveats: [] as string[],
  };
}

const working = answerFor(spotlight);
const broken = answerFor({
  ...spotlight,
  "logic.ts": spotlight["logic.ts"].replace("state.get().selected", "state.get().nobody"),
});

interface Scripted {
  provider: LlmProvider;
  prompts: string[];
  rounds: string[];
}

function scriptedProvider(answers: object[]): Scripted {
  const prompts: string[] = [];
  const rounds: string[] = [];
  let call = 0;

  const provider: LlmProvider = {
    name: "scripted",
    real: false,
    model: "scripted-1",
    async generateText(_opts: GenerateTextOptions) {
      throw new Error("revision should never ask for prose");
    },
    async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      prompts.push(opts.prompt);

      const wantsTests = opts.schema.safeParse({ tests: REVISED_TESTS });
      if (wantsTests.success) {
        return {
          object: wantsTests.data,
          usage: { provider: "scripted", model: "scripted-1", inputTokens: 10, outputTokens: 20 },
        };
      }

      rounds.push(opts.prompt);
      const answer = answers[Math.min(call, answers.length - 1)];
      call++;
      return {
        object: opts.schema.parse(answer),
        usage: { provider: "scripted", model: "scripted-1", inputTokens: 100, outputTokens: 200 },
      };
    },
  };

  return { provider, prompts, rounds };
}

const run = (
  scripted: Scripted,
  runTests?: (files: GoofBundleFiles) => Promise<ValidationProblem[]>
) =>
  reviseGoof({
    provider: scripted.provider,
    example,
    description: "A randomly chosen viewer gets the mic.",
    feedback: "also read the picked viewer's messages out loud",
    previousScenarios: PREVIOUS,
    scenarios: AMENDED,
    currentFiles: spotlight,
    maxAttempts: 3,
    runTests,
  });

describe("buildRevisePrompt", () => {
  const prompt = buildRevisePrompt(
    "A randomly chosen viewer gets the mic.",
    "also read the picked viewer's messages out loud",
    PREVIOUS,
    AMENDED,
    spotlight,
    REVISED_TESTS
  );

  test("carries the streamer's feedback verbatim", () => {
    assert.match(prompt, /also read the picked viewer's messages out loud/);
  });

  test("marks the new sentence and leaves the unchanged ones plain", () => {
    assert.match(prompt, /The picked viewer's messages are spoken aloud in a voice\. {2}← NEW/);
    assert.match(prompt, /- A viewer who typed !play can be picked at random\.\n/);
  });

  test("shows the running bundle, with the test file only as fixed input", () => {
    assert.match(prompt, /The tests it has to pass/);
    const bundleSection = prompt.slice(prompt.indexOf("## The bundle as it runs now"));
    assert.match(bundleSection, /capabilities\.ts/);
    assert.doesNotMatch(
      bundleSection,
      new RegExp(BUNDLE_TEST.replace(".", "\\.")),
      "the editable sources must not include logic.test.ts — it is shown above as fixed input"
    );
  });

  test("forbids touching anything the change did not ask for", () => {
    assert.match(prompt, /Change only what the request needs/);
    assert.match(prompt, /must\s+not\s+move/);
  });
});

describe("buildReviseTestsPrompt", () => {
  const prompt = buildReviseTestsPrompt(
    "A randomly chosen viewer gets the mic.",
    PREVIOUS,
    AMENDED,
    "export default [/* the current cases */];"
  );

  test("shows the current test file as the anchor", () => {
    assert.match(prompt, /the current cases/);
    assert.match(prompt, /keep each of them/);
  });

  test("shows the scenario diff", () => {
    assert.match(prompt, /← NEW/);
  });
});

describe("reviseGoof", () => {
  test("a revision that validates first time costs one round plus its tests call", async () => {
    const scripted = scriptedProvider([working]);
    const result = await run(scripted);

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 1);
    assert.equal(result.usage.calls, 2, "the revise round, plus the reviseTests call");
    assert.equal(result.tests.tests, REVISED_TESTS);
  });

  test("round one is a revise prompt; round two is an ordinary repair", async () => {
    const scripted = scriptedProvider([broken, working]);
    const result = await run(scripted);

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 2);
    assert.match(scripted.rounds[0], /This goof is already running on a stream/);
    assert.match(scripted.rounds[1], /does not pass validation/);
    assert.match(scripted.rounds[1], /Property 'nobody' does not exist/);
  });

  test("a failing test feeds the repair round, same as a fresh build", async () => {
    const scripted = scriptedProvider([working, working]);
    let asked = 0;
    const result = await run(scripted, async () => {
      asked++;
      return asked === 1
        ? [{ file: BUNDLE_TEST, line: 0, message: "The picked viewer's messages are spoken aloud in a voice.: nothing was spoken" }]
        : [];
    });

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 2);
    assert.match(scripted.rounds[1], /nothing was spoken/);
  });
});

/**
 * A revision's first round, in its v2 shape.
 *
 * The v1 shape for this call was the last place in the pipeline still saying "answer with the
 * complete bundle again, every file, including the ones you did not touch" — the instruction
 * `docs/STATUS.md` names as the cause of the 2026-09-28 racing-animation bug, sitting on the
 * one call a streamer watches happen against an overlay they are looking at right then.
 *
 * The claim being tested is not that the round is *careful*. It is that there is **no path**
 * from one file to another: the answer schema has one field and it is not a file, and the
 * other four come back byte-for-byte identical whatever the model says.
 */

describe("buildEditRevisePrompt", () => {
  const prompt = buildEditRevisePrompt(
    "A randomly chosen viewer gets the mic.",
    "also read the picked viewer's messages out loud",
    PREVIOUS,
    AMENDED,
    spotlight,
    REVISED_TESTS
  );

  test("carries the same content as the v1 shape", () => {
    assert.match(prompt, /also read the picked viewer's messages out loud/);
    assert.match(prompt, /The picked viewer's messages are spoken aloud in a voice\. {2}← NEW/);
    assert.match(prompt, /The bundle as it runs now/);
    assert.match(prompt, /capabilities\.ts/);
  });

  test("says the files are already there, so the model does not ask for them", () => {
    assert.match(prompt, /The files are already here/);
    assert.match(prompt, /edit_file/);
  });

  test("does not contain the instruction 1c10eb4 was written to remove", () => {
    // The exact reversal, and the reason this prompt exists. A round that re-emits every
    // file can rewrite one it was not asked about, and a revision is the round where a
    // streamer is watching.
    assert.doesNotMatch(prompt, /complete bundle again/i);
    assert.doesNotMatch(prompt, /every file, including/i);
  });

  test("the regression fence is stated as a structural fact, not a request", () => {
    assert.match(prompt, /byte-for-byte identical/);
    assert.match(prompt, /not rebuilding the goof/);
  });
});

/** A v2 provider: `runAgent` drives `agentModel` directly, so a scripted model is the script. */
function scriptedAgent(steps: Array<{ toolName: string; input: unknown }>): {
  provider: LlmProvider;
  prompts: string[];
  calls: () => number;
} {
  type MockTurn = Awaited<ReturnType<InstanceType<typeof MockLanguageModelV4>["doGenerate"]>>;
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (opts): Promise<MockTurn> => {
      const turn = turns++;
      const step = steps[turn];
      if (step === undefined) {
        throw new Error(`scriptedAgent: the loop asked for turn ${turn}, past the script`);
      }
      const input = typeof step.input === "string" ? step.input : JSON.stringify(step.input);
      return {
        content: [{ type: "tool-call", toolCallId: `call-${turn}`, toolName: step.toolName, input }],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        usage: {
          inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 50, text: 50, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  let turns = 0;
  const provider: LlmProvider = {
    name: "scripted",
    real: true,
    model: "scripted-v1",
    agentModel: model,
    agentView: {
      vendorName: "scripted",
      modelId: "scripted-v1",
      schemaLeadsTheRequest: false,
      reasoningOptions: () => undefined,
    },
    async generateText(opts) {
      // Only reachable if a v2 path quietly fell back to the one-shot call, which is the
      // regression these tests exist to catch.
      prompts.push(opts.prompt);
      throw new Error("reviseGoof under v2 must not call the one-shot path");
    },
    async generateObject() {
      throw new Error("reviseGoof under v2 must not call the one-shot path");
    },
  };
  return { provider, prompts, calls: () => turns };
}

const VIEW_OLD = "  if (!state.selected) return null;";
const VIEW_NEW = "  if (!state.selected) return null;\n  // fade the card in over 200ms";
/** A real anchor in spotlight's `logic.ts`, so the repair round's edit is a match and not a refusal. */
const LOGIC_OLD = '  const pool = goof.pool.create("!play");';
const LOGIC_NEW = '  const pool = goof.pool.create("!play"); // repaired round';

/**
 * The tests file `reviseTests` answers with in the v2 scripts below.
 *
 * Written rather than spliced, for one reason: `missingScenarioCases` matches each approved
 * sentence against the file as flattened text, and the spotlight bundle's own cases are named
 * differently from the sentences these tests revise against. A file that misses one costs
 * `reviseTests` a second model call, and the script would then be answering the *correction*
 * turn with the revise round's `edit_file` — a failure that reads like a bug in the round.
 * All three sentences appear here so the scripts stay at one tests call each, which is what
 * the turn count below is asserting.
 *
 * Worth knowing as a cost rather than a fixture detail: **a revision whose change adds a
 * sentence pays a second tests call** whenever the first answer does not name it verbatim.
 */
const REVISED_TESTS_WITH_NEW_SENTENCE = `import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const tests: GoofTestCase<State>[] = [
  {
    name: "A viewer who typed !play can be picked at random.",
    demonstrates: 1,
    async run(test) {
      await test.say("!play", "pixel_pat");
      await test.beat("pixel_pat is in the pool");
      test.assert(test.controls().some((c) => c.id === "reroll"), "the panel still offers reroll");
    },
  },
  {
    name: "The picked viewer's name shows on the overlay.",
    demonstrates: 2,
    async run(test) {
      await test.say("!play", "pixel_pat");
      test.assert(test.state().selected !== null, "somebody is spotlighted");
    },
  },
  {
    name: "The picked viewer's messages are spoken aloud in a voice.",
    demonstrates: 3,
    async run(test) {
      await test.say("!play", "pixel_pat");
      await test.say("hello everyone", "pixel_pat");
      await test.beat("pixel_pat is picked up by a voice");
      test.assert(test.spoken().length > 0, "their message is read aloud");
    },
  },
];

export default tests;
`;

/** `runTests`'s real signature, named so the two scripted providers in this file stay apart. */
type RunTests = (files: GoofBundleFiles) => Promise<ValidationProblem[]>;

/** A `lookup` the loop may call, so `edit_file` is never the only tool it can see. */
const stubLookup: CodegenTool = {
  name: "lookup",
  description: "read something by name",
  inputSchema: z.object({ name: z.string() }),
  execute: () => "fadeIn(durationMs: 200)",
};

describe("reviseGoof under v2", () => {
  const revise = (provider: LlmProvider, runTests?: RunTests) =>
    reviseGoof({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      feedback: "also read the picked viewer's messages out loud",
      previousScenarios: PREVIOUS,
      scenarios: AMENDED,
      currentFiles: spotlight,
      name: "Viewer Spotlight",
      summary: "One viewer at a time gets the mic.",
      maxAttempts: 3,
      tools: [stubLookup],
      runTests,
    });

  test("one edit and one {caveats} answer converges in a single round", async () => {
    const scripted = scriptedAgent([
      // The reviseTests call, which owns logic.test.ts and answers with it.
      { toolName: "submit_answer", input: { tests: REVISED_TESTS_WITH_NEW_SENTENCE } },
      // The revise round: edit the one file the change is about.
      { toolName: "edit_file", input: { file: "view.tsx", oldString: VIEW_OLD, newString: VIEW_NEW } },
      { toolName: "submit_answer", input: { caveats: [] } },
    ]);

    const result = await revise(scripted.provider, async () => []);

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 1, "one round — the change converged");
    assert.equal(scripted.calls(), 3, "two calls: the tests call, then the round's edit and answer");
  });

  test("a file the change did not name comes back byte-for-byte identical", async () => {
    // The impossibility claim, tested as an impossibility: a revision round asked to change
    // the view, with `controls.ts` and `logic.ts` sitting right there, must not touch them.
    const scripted = scriptedAgent([
      { toolName: "submit_answer", input: { tests: REVISED_TESTS_WITH_NEW_SENTENCE } },
      { toolName: "edit_file", input: { file: "view.tsx", oldString: VIEW_OLD, newString: VIEW_NEW } },
      { toolName: "submit_answer", input: { caveats: [] } },
    ]);

    const result = await revise(scripted.provider, async () => []);
    assert.equal(result.ok, true);
    const files = result.attempts[0].files;

    assert.ok(files["view.tsx"].includes("fade the card in over 200ms"), "the edit landed");
    for (const untouched of ["logic.ts", "controls.ts", "state.ts", "capabilities.ts"] as const) {
      assert.equal(files[untouched], spotlight[untouched], `${untouched} must be untouched`);
    }
  });

  test("the answer has nowhere to return a file through, so a rewrite is not expressible", async () => {
    // The schema itself, rather than the round's behaviour: a model that wanted to hand back
    // a rewritten `controls.ts` has one field available and it is `caveats`.
    assert.deepEqual(Object.keys(editAnswerSchema.shape), ["caveats"]);
  });

  test("the name comes from the running definition, not from the model", async () => {
    const scripted = scriptedAgent([
      { toolName: "submit_answer", input: { tests: REVISED_TESTS_WITH_NEW_SENTENCE } },
      { toolName: "edit_file", input: { file: "view.tsx", oldString: VIEW_OLD, newString: VIEW_NEW } },
      { toolName: "submit_answer", input: { caveats: [] } },
    ]);

    const result = await revise(scripted.provider, async () => []);
    assert.equal(result.ok, true);
    // `storeGoofVersion` writes the name off the definition row, so a name the model could
    // answer was being discarded on store anyway. The edit shape loses nothing.
    assert.equal(result.name, "Viewer Spotlight");
  });

  test("logic.test.ts is not editable, and the round's file comes from reviseTests", async () => {
    const scripted = scriptedAgent([
      { toolName: "submit_answer", input: { tests: REVISED_TESTS_WITH_NEW_SENTENCE } },
      {
        toolName: "edit_file",
        input: { file: "logic.test.ts", oldString: "export default", newString: "export default []" },
      },
      { toolName: "submit_answer", input: { caveats: [] } },
    ]);

    const result = await revise(scripted.provider, async () => []);
    assert.equal(result.ok, true);
    // The refused call throws inside the tool, so the SDK hands the model an error it can read
    // and the round carries on to its answer — three scripted turns for a call that changed
    // nothing. The test file in the bundle is the one `reviseTests` wrote, verbatim.
    assert.equal(result.attempts[0].files[BUNDLE_TEST], REVISED_TESTS_WITH_NEW_SENTENCE.trim());
  });

  test("a revision whose edit breaks a test falls into the ordinary repair round", async () => {
    // Round one edits the view; the rewritten tests then fail on the bundle. Round two is
    // `repairBundle`, which has been edit-shaped since 1c10eb4 — this is the boundary between
    // the two shapes, and the one place a revision is a repair.
    const scripted = scriptedAgent([
      { toolName: "submit_answer", input: { tests: REVISED_TESTS_WITH_NEW_SENTENCE } },
      { toolName: "edit_file", input: { file: "view.tsx", oldString: VIEW_OLD, newString: VIEW_NEW } },
      { toolName: "submit_answer", input: { caveats: [] } },
      { toolName: "edit_file", input: { file: "logic.ts", oldString: LOGIC_OLD, newString: LOGIC_NEW } },
      { toolName: "submit_answer", input: { caveats: [] } },
    ]);

    let asked = 0;
    const result = await revise(scripted.provider, async () => {
      asked++;
      return asked === 1
        ? [{ file: "logic.test.ts", line: 0, message: "A viewer who typed !play can be picked at random.: nothing was picked" }]
        : [];
    });

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 2, "round two is a repair, and the third round");
    // The repair round's edit landed in the file the problem named, and nowhere else.
    const files = result.attempts[1].files;
    assert.ok(files["logic.ts"].includes("repaired round"));
    // Carried forward, not reverted: round two's working copy is seeded from round one, so
    // the view keeps the edit round one made. The claim is that the *repair* added nothing
    // to it — the same working-copy rule `editFile.test.ts` pins for a repair on its own.
    assert.equal(files["view.tsx"], result.attempts[0].files["view.tsx"]);
  });
});

/**
 * The output ceiling has to match the answer shape.
 *
 * This is the one that cost the run, and the obvious reading of the number is wrong in both
 * directions. A round whose answer is `{caveats: string[]}` is not "cheap" — the ceiling is
 * per *call*, and a v2 round's call is the whole agent loop, so thinking and every
 * `edit_file` argument come out of the same budget. Too low truncates a real edit. But the
 * **bundle's** 32k is a ceiling thinking can consume before the model has made a single tool
 * call, and a round truncated before it acts has spent the whole thing and produced nothing.
 *
 * Measured on a failed revision (2026-09-29): every failing round landed on exactly 32,000
 * output tokens, or 64,000 across a retry, and at 1.9 characters per token those were prose
 * rather than code — a model cut off mid-thought, never reaching `submit_answer`.
 */
describe("the output ceiling matches the answer shape", () => {
  test("an edit-shaped round gets the edit ceiling, not the bundle's", () => {
    // As a relationship rather than a number, so retuning either one does not fail this and
    // the thing being protected — the edit round's budget not being the bundle's — holds.
    assert.ok(MAX_EDIT_OUTPUT_TOKENS < MAX_BUNDLE_OUTPUT_TOKENS);
    assert.ok(
      MAX_EDIT_OUTPUT_TOKENS >= 8_000,
      "generous enough for thinking at BUNDLE_REASONING plus a few edit_file arguments"
    );
  });
});

/**
 * The retry correction has to match the round's answer shape.
 *
 * Both shapes shared one correction, and the shared one tells the model to *"reply with only
 * the JSON object this schema describes"* and to *"keep every file as short as it can be"*. An
 * edit-shaped round's answer is `{caveats}` — there are no files in it. Correct, and not the
 * thing that failed the run: the round never got far enough for the correction to matter,
 * because it had already spent its whole output budget. Kept because the next round that does
 * run out has to be told something true about what to do instead.
 */
describe("the retry correction matches the answer shape", () => {
  test("an edit-shaped round is told to submit, not to write the files out", () => {
    assert.match(answerAgainFor(true), /call \`submit_answer\`/);
    assert.match(answerAgainFor(true), /not part of this answer/);
  });

  test("a whole-bundle round keeps the compact-files instruction", () => {
    assert.match(answerAgainFor(false), /Keep every file as short as it can be/);
  });

  test("neither correction tells an edit-shaped round to produce files", () => {
    // The property, rather than the two strings: the edit correction must not contain the
    // bundle instruction, so a future edit to one cannot leak into the other.
    assert.doesNotMatch(answerAgainFor(true), /Keep every file/);
  });
});

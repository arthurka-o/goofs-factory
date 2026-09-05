import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  LlmObjectCompletion,
  LlmProvider,
} from "@goofs/llm";
import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import type { Scenario } from "@goofs/types";
import { reviseGoof } from "../src/pipeline";
import { buildRevisePrompt, buildReviseTestsPrompt, type WorkedExample } from "../src/prompt";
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

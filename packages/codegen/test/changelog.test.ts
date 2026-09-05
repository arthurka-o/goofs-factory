import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  LlmObjectCompletion,
  LlmProvider,
} from "@goofs/llm";
import type { Scenario } from "@goofs/types";
import { writeChangelog } from "../src/changelog";
import { buildChangelogPrompt } from "../src/prompt";

const PREVIOUS: Scenario[] = [
  { text: "A viewer who typed !play can be picked at random.", outward: false },
];
const AMENDED: Scenario[] = [
  ...PREVIOUS,
  { text: "The picked viewer's name shows on the overlay for eight seconds.", outward: false },
];
const FEEDBACK = "the name should stay up for eight seconds, not two";

function scriptedProvider(lines: string[]): LlmProvider {
  return {
    name: "scripted",
    real: false,
    model: "scripted-1",
    async generateText(_opts: GenerateTextOptions) {
      throw new Error("the changelog call should ask for an object");
    },
    async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      return {
        object: opts.schema.parse({ lines }),
        usage: { provider: "scripted", model: "scripted-1", inputTokens: 8, outputTokens: 12 },
      };
    },
  };
}

describe("buildChangelogPrompt", () => {
  const prompt = buildChangelogPrompt(PREVIOUS, AMENDED, FEEDBACK);

  test("carries the feedback and the scenario diff", () => {
    assert.match(prompt, /the name should stay up for eight seconds, not two/);
    assert.match(prompt, /← NEW/);
  });

  test("asks for stream terms, not a code diff", () => {
    assert.match(prompt, /No version numbers, no file names/);
  });

  test("says nothing about falling short when there are no caveats", () => {
    assert.doesNotMatch(prompt, /fell short/);
  });

  test("tells the model to write around a caveat rather than the request", () => {
    const withCaveat = buildChangelogPrompt(PREVIOUS, AMENDED, FEEDBACK, [
      "The name is shown for as long as the platform can, not a fixed eight seconds.",
    ]);
    assert.match(withCaveat, /fell short/);
    assert.match(withCaveat, /not a fixed eight seconds/);
  });
});

describe("writeChangelog", () => {
  test("returns the model's lines when there are one to three", async () => {
    const result = await writeChangelog({
      provider: scriptedProvider(["The winner's name now stays on screen for eight seconds."]),
      previousScenarios: PREVIOUS,
      scenarios: AMENDED,
      feedback: FEEDBACK,
    });
    assert.deepEqual(result.lines, [
      "The winner's name now stays on screen for eight seconds.",
    ]);
  });

  test("trims blank lines and caps at three", async () => {
    const result = await writeChangelog({
      provider: scriptedProvider(["  one  ", "", "two", "   ", "three", "four"]),
      previousScenarios: PREVIOUS,
      scenarios: AMENDED,
      feedback: FEEDBACK,
    });
    assert.deepEqual(result.lines, ["one", "two", "three"]);
  });

  test("an empty answer is an empty changelog, not a throw", async () => {
    const result = await writeChangelog({
      provider: scriptedProvider([]),
      previousScenarios: PREVIOUS,
      scenarios: AMENDED,
      feedback: FEEDBACK,
    });
    assert.deepEqual(result.lines, []);
  });

  test("caveats reach the prompt the model actually answers", async () => {
    let seenPrompt = "";
    const capturing: LlmProvider = {
      name: "scripted",
      real: false,
      model: "scripted-1",
      async generateText(_opts: GenerateTextOptions) {
        throw new Error("the changelog call should ask for an object");
      },
      async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
        seenPrompt = opts.prompt;
        return {
          object: opts.schema.parse({ lines: ["The name stays up as long as it can."] }),
          usage: { provider: "scripted", model: "scripted-1", inputTokens: 8, outputTokens: 12 },
        };
      },
    };

    await writeChangelog({
      provider: capturing,
      previousScenarios: PREVIOUS,
      scenarios: AMENDED,
      feedback: FEEDBACK,
      caveats: ["The platform has no fixed-duration display, only as-long-as-it-can."],
    });

    assert.match(seenPrompt, /no fixed-duration display/);
  });
});

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  LlmAnswerUnusableError,
  type GenerateObjectOptions,
  type GenerateTextOptions,
  type LlmObjectCompletion,
  type LlmProvider,
} from "@goofs/llm";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import { missingScenarioCases, NoTestsWrittenError, writeTests } from "../src/tests";
import type { WorkedExample } from "../src/prompt";
import { readBundle } from "./bundles";

/**
 * The call that writes the acceptance criteria, against a provider that answers from a script.
 *
 * What cannot be tested here is whether the tests it writes are *good* — that needs a real
 * vendor and a person reading the file, which is what a probe is for. What can be tested is
 * everything around it: that a sentence the streamer approved is asked for again when it does
 * not come back, that a run with no criteria at all stops before a round is spent, and that
 * both are reported rather than swallowed.
 */

const spotlight = readBundle("spotlight");
const example: WorkedExample = {
  description: "A randomly chosen viewer gets their name on stream and their messages spoken.",
  files: spotlight,
};

const approved = [
  { text: "rerolling before anyone has opted in selects nobody and says why", outward: false },
  { text: "a viewer who typed the join command can be spotlighted", outward: false },
];

/** A test file carrying a case named after each of `names`, and nothing else of substance. */
function fileNaming(names: string[]): string {
  return [
    'import type { GoofTestCase } from "@goofs/goof-sdk";',
    'import type { State } from "./state";',
    "const tests: GoofTestCase<State>[] = [",
    ...names.map((name) => `  { name: ${JSON.stringify(name)}, async run(test) {} },`),
    "];",
    "export default tests;",
  ].join("\n");
}

function scripted(answers: string[]): { provider: LlmProvider; prompts: string[] } {
  const prompts: string[] = [];
  let call = 0;
  const provider: LlmProvider = {
    name: "scripted",
    real: false,
    model: "scripted-1",
    async generateText(_opts: GenerateTextOptions) {
      throw new Error("writing tests should never ask for prose");
    },
    async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      prompts.push(opts.prompt);
      const answer = answers[Math.min(call, answers.length - 1)];
      call++;
      return {
        object: opts.schema.parse({ tests: answer }),
        usage: { provider: "scripted", model: "scripted-1", inputTokens: 100, outputTokens: 50 },
      };
    },
  };
  return { provider, prompts };
}

describe("writing the tests before the code", () => {
  test("the sentences are what it is asked to write cases for", async () => {
    const { provider, prompts } = scripted([fileNaming(approved.map((s) => s.text))]);
    const written = await writeTests({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      scenarios: approved,
    });

    assert.deepEqual(written.missing, []);
    assert.match(prompts[0], /rerolling before anyone has opted in/);
    assert.match(prompts[0], /name it with that sentence\nexactly/);
    assert.match(
      prompts[0],
      /The implementation does not exist/,
      "the whole point of the call is that there is nothing yet for the tests to agree with"
    );
  });

  test("it is told not to import files that have not been written", async () => {
    const { provider, prompts } = scripted([fileNaming([])]);
    await writeTests({ provider, example, description: "A viewer gets the mic." });

    assert.match(prompts[0], /never import `controls\.ts`/);
    assert.match(prompts[0], /string literals/);
  });

  test("a fenced answer is unwrapped, like any other generated file", async () => {
    const body = fileNaming(["a viewer who typed the join command can be spotlighted"]);
    const { provider } = scripted(["```ts\n" + body + "\n```"]);
    const written = await writeTests({ provider, example, description: "d" });

    assert.equal(written.tests, body);
  });

  /**
   * The sentence is the case name and the case name is what a failing round reports back, so a
   * paraphrase costs the streamer the only thread between what they approved and what broke.
   * One more small call is worth it; failing the build over a quotation mark is not.
   */
  test("a sentence that did not come back as a name is asked for once more", async () => {
    const { provider, prompts } = scripted([
      fileNaming([approved[0].text]),
      fileNaming(approved.map((s) => s.text)),
    ]);
    const written = await writeTests({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      scenarios: approved,
    });

    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /a viewer who typed the join command can be spotlighted/);
    assert.doesNotMatch(
      prompts[1].split("Your file is missing")[0],
      /Your file is missing/,
      "the correction is appended, so the cached prefix still serves the input"
    );
    assert.deepEqual(written.missing, [], "the second answer carries both names");
    assert.equal(written.usage.outputTokens, 100, "both calls were billed");
  });

  /**
   * Reported, not thrown, and not left to validation either: a bundle round cannot fix a name
   * in a file it is forbidden to edit, so failing the run here would cost three rounds to
   * enforce a quotation.
   */
  test("a name that never arrives is reported and the run continues", async () => {
    const { provider } = scripted([fileNaming([approved[0].text])]);
    const written = await writeTests({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      scenarios: approved,
    });

    assert.deepEqual(
      written.missing.map((scenario) => scenario.text),
      [approved[1].text]
    );
    assert.ok(written.tests.includes(approved[0].text), "what did arrive is still used");
  });

  /** No acceptance criteria is the state the whole step exists to prevent reaching by accident. */
  test("nothing at all stops the generation before a round is spent", async () => {
    const { provider, prompts } = scripted([""]);

    await assert.rejects(
      writeTests({ provider, example, description: "A viewer gets the mic." }),
      NoTestsWrittenError
    );
    assert.equal(prompts.length, 1, "and it does not pay to be told nothing twice");
  });

  test("an unusable answer is asked for once more and billed for both", async () => {
    let call = 0;
    const provider: LlmProvider = {
      name: "scripted",
      real: false,
      model: "scripted-1",
      async generateText(_opts: GenerateTextOptions) {
        throw new Error("writing tests should never ask for prose");
      },
      async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
        if (++call === 1) {
          throw new LlmAnswerUnusableError("unusable", {
            usage: {
              provider: "scripted",
              model: "scripted-1",
              inputTokens: 10,
              outputTokens: 20,
            },
          });
        }
        return {
          object: opts.schema.parse({ tests: fileNaming([]) }),
          usage: { provider: "scripted", model: "scripted-1", inputTokens: 100, outputTokens: 50 },
        };
      },
    };

    const written = await writeTests({ provider, example, description: "d" });

    assert.equal(written.usage.inputTokens, 110, "the discarded answer was still paid for");
    assert.equal(written.usage.outputTokens, 70);
  });
});

describe("which sentences have a case named after them", () => {
  test("finds a name written exactly, however it is quoted", () => {
    const scenarios = [{ text: "the board keeps its size", outward: false }];

    assert.deepEqual(missingScenarioCases(`{ name: "the board keeps its size" }`, scenarios), []);
    assert.deepEqual(missingScenarioCases(`{ name: 'the board keeps its size' }`, scenarios), []);
  });

  test("a name broken across two source lines still matches", () => {
    const scenarios = [{ text: "the board keeps its size", outward: false }];
    const source = `{\n  name:\n    "the board keeps\n     its size",\n}`;

    assert.deepEqual(missingScenarioCases(source, scenarios), []);
  });

  test("a paraphrase does not", () => {
    const scenarios = [{ text: "the board keeps its size", outward: false }];

    assert.deepEqual(
      missingScenarioCases(`{ name: "the board keeps the same size" }`, scenarios),
      scenarios
    );
  });

  test("the real bundle's own tests carry the sentences they assert", () => {
    const scenarios = [
      { text: "rerolling before anyone has opted in selects nobody and says why", outward: false },
      { text: "only the spotlighted viewer is voiced", outward: false },
    ];

    assert.deepEqual(missingScenarioCases(spotlight[BUNDLE_TEST], scenarios), []);
  });
});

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
import { missingScenarioCases, NoTestsWrittenError, reviseTests, writeTests } from "../src/tests";
import { typecheckTestsFile } from "../src/typecheck";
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

describe("a test file that does not compile", () => {
  /**
   * The defect this whole block exists for. `logic.test.ts` is written before round one and no
   * round may touch it afterwards, so an error in it is not a failed round — it is a run whose
   * remaining rounds all report the same problem about a file the model cannot open. Recorded
   * instance: `Property 'restart' does not exist on type 'GoofTest<State> & TwitchTestSteps'`,
   * a method invented on the handle, surfaced after a round had been paid for.
   */
  const INVENTED_STEP = `import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";
const tests: GoofTestCase<State>[] = [
  { name: "a viewer who typed the join command can be spotlighted", async run(test) {
      await test.restart();
    } },
];
export default tests;
`;

  test("every shipped bundle's own test file is clean", () => {
    // The false-positive budget. This check runs on every generation and every firing costs a
    // model call to explain, so a gate that objects to a fixture in the repo is a gate nobody
    // can act on. Bingo is the hard case: its cases index into state that does not exist yet.
    for (const slug of ["spotlight", "bingo", "curtain", "soundboard"]) {
      const platforms = slug === "curtain" ? ["twitch"] : [];
      assert.deepEqual(
        typecheckTestsFile(readBundle(slug)[BUNDLE_TEST], platforms as never[]),
        [],
        `${slug}'s own tests compile before its bundle exists`
      );
    }
  });

  test("a method invented on the handle is the error it was recorded as", () => {
    const problems = typecheckTestsFile(INVENTED_STEP);

    assert.equal(problems.length, 1);
    assert.match(problems[0].message, /'restart' does not exist/);
    assert.equal(problems[0].file, BUNDLE_TEST, "reported against the file the model wrote");
    assert.ok(problems[0].line > 0, "with a line to go to");
  });

  test("what it can reach without a bundle is the SDK surface", () => {
    const cases: [string, string, RegExp][] = [
      [
        "a name the SDK does not export",
        `import type { GoofTestCase, GoofTestx } from "@goofs/goof-sdk";\nexport default [] as GoofTestCase<unknown>[];\n`,
        /has no exported member named 'GoofTestx'/,
      ],
      [
        "an argument of the wrong type",
        `import type { GoofTestCase } from "@goofs/goof-sdk";
export default [{ name: "n", async run(t) { await t.press(42); } }] as GoofTestCase<unknown>[];\n`,
        /'number' is not assignable to parameter of type 'string'/,
      ],
      [
        "a Twitch take step on a goof that did not pick Twitch",
        `import type { GoofTestCase } from "@goofs/goof-sdk";
export default [{ name: "n", async run(t) { await t.setViewers(5); } }] as GoofTestCase<unknown>[];\n`,
        /'setViewers' does not exist/,
      ],
      [
        "a default export that is not a list of cases",
        `export default { name: "x" };\n`,
        /is missing the following properties from type 'GoofTestCase/,
      ],
      [
        "no default export at all",
        `const tests = [{ name: "x" }];\n`,
        /is not a module/,
      ],
    ];

    for (const [what, source, expected] of cases) {
      const problems = typecheckTestsFile(source);
      assert.equal(problems.length, 1, `${what} is caught exactly once`);
      assert.match(problems[0].message, expected);
    }
  });

  test("a Twitch take step is fine on a goof that picked Twitch", () => {
    const source = `import type { GoofTestCase } from "@goofs/goof-sdk";
export default [{ name: "n", async run(t) { await t.setViewers(5); } }] as GoofTestCase<unknown, "twitch">[];\n`;

    assert.deepEqual(typecheckTestsFile(source, ["twitch"]), []);
  });

  /** The correction has to be readable by the model, in the form the repair loop already uses. */
  test("a file that does not compile is named in the next prompt, once", async () => {
    const { provider, prompts } = scripted([INVENTED_STEP, fileNaming(approved.map((s) => s.text))]);
    const written = await writeTests({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      scenarios: approved,
    });

    assert.equal(prompts.length, 2, "one correction, not one per problem");
    assert.match(prompts[1], /your file does not compile/i);
    assert.match(prompts[1], /'restart' does not exist/);
    assert.deepEqual(written.typeProblems, [], "the second answer fixed it");
    assert.equal(written.usage.outputTokens, 100, "both calls were billed");
  });

  test("what survives the correction is reported, and the run continues", async () => {
    // As with a missing name: reported rather than thrown, because failing the build over a
    // defect the streamer did not write and cannot see is worse than a run that reports it.
    const { provider, prompts } = scripted([INVENTED_STEP, INVENTED_STEP]);
    const written = await writeTests({ provider, example, description: "d" });

    assert.equal(prompts.length, 2, "it does not pay to be told the same thing twice");
    assert.equal(written.typeProblems.length, 1, "and the defect is on the result");
    assert.match(written.typeProblems[0].message, /'restart' does not exist/);
  });

  test("an empty second answer keeps the first file rather than handing over nothing", async () => {
    const { provider } = scripted([INVENTED_STEP, ""]);
    const written = await writeTests({ provider, example, description: "d" });

    assert.match(written.tests, /test\.restart\(\)/, "the version that has content");
    assert.equal(written.typeProblems.length, 1, "with its defect still reported");
  });

  test("a missing name and a compile error are corrected in one call", async () => {
    // Two facts about one file, asked about together: a second correction pass is a second
    // chance to make the file worse.
    const noNames = INVENTED_STEP.replace(
      'name: "a viewer who typed the join command can be spotlighted"',
      'name: "something else"'
    );
    const { provider, prompts } = scripted([noNames, fileNaming(approved.map((s) => s.text))]);
    const written = await writeTests({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      scenarios: approved,
    });

    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /'restart' does not exist/);
    assert.match(prompts[1], /a viewer who typed the join command can be spotlighted/);
    assert.deepEqual(written.missing, []);
    assert.deepEqual(written.typeProblems, []);
  });

  test("a clean file is asked about nothing at all", async () => {
    const { provider, prompts } = scripted([fileNaming(approved.map((s) => s.text))]);
    const written = await writeTests({
      provider,
      example,
      description: "d",
      scenarios: approved,
    });

    assert.equal(prompts.length, 1, "the common case costs one call and nothing else");
    assert.deepEqual(written.typeProblems, []);
  });

  /** A revision freezes the rewritten file the same way a fresh build freezes a new one. */
  test("reviseTests gates the rewritten file too", async () => {
    const { provider, prompts } = scripted([INVENTED_STEP, fileNaming(approved.map((s) => s.text))]);
    const written = await reviseTests({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      scenarios: approved,
      previousScenarios: approved.slice(0, 1),
      previousTests: spotlight[BUNDLE_TEST],
    });

    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /'restart' does not exist/);
    assert.deepEqual(written.typeProblems, []);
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

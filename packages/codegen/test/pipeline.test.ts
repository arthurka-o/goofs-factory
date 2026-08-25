import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  LlmAnswerUnusableError,
  type GenerateObjectOptions,
  type GenerateTextOptions,
  type LlmObjectCompletion,
  type LlmProvider,
} from "@goofs/llm";
import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import { generateGoof } from "../src/pipeline";
import { buildSystemPrompt, type WorkedExample } from "../src/prompt";
import type { ValidationProblem } from "../src/validate";
import { readBundle } from "./bundles";

/**
 * The loop, against a provider that answers from a script.
 *
 * A model is not needed to test the thing around the model, and this is the part that has to
 * keep working for free: the repair loop is where a generation run spends a streamer's money,
 * and "does it stop" is not a question to answer by watching a bill. Scripted answers make
 * every path — converges, converges immediately, never converges — a deterministic test that
 * runs on a fresh checkout with no credentials.
 */

const spotlight = readBundle("spotlight");
const example: WorkedExample = {
  description: "A randomly chosen viewer gets their name on stream and their messages spoken.",
  files: spotlight,
};

/**
 * The answer shape `generateBundle` asks for, built from a bundle on disk.
 *
 * Every optional file of the bundle is carried through, which is load-bearing rather than
 * tidy: a field missing here mirrors a field missing from the schema, and a field missing
 * from the schema is a file the model cannot return however loudly the prompt asks for it.
 * That is exactly how `logic.test.ts` was asked for, wired into the pipeline, and silently
 * never produced.
 */
function answerFor(files: GoofBundleFiles) {
  return {
    name: "Viewer Spotlight",
    summary: "One viewer at a time gets the mic.",
    state: files["state.ts"],
    controls: files["controls.ts"],
    logic: files["logic.ts"],
    capabilities: files["capabilities.ts"],
    view: files["view.tsx"] ?? "",
    tests: files[BUNDLE_TEST] ?? "",
  };
}

const broken = answerFor({
  ...spotlight,
  "logic.ts": spotlight["logic.ts"].replace("state.get().selected", "state.get().nobody"),
});
const working = answerFor(spotlight);

interface Scripted {
  provider: LlmProvider;
  /** Every user prompt sent, in order. */
  prompts: string[];
  systems: string[];
}

function scriptedProvider(answers: object[]): Scripted {
  const prompts: string[] = [];
  const systems: string[] = [];
  let call = 0;

  const provider: LlmProvider = {
    name: "scripted",
    real: false,
    model: "scripted-1",
    async generateText(_opts: GenerateTextOptions) {
      throw new Error("the pipeline should never ask for prose");
    },
    async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      prompts.push(opts.prompt);
      systems.push(opts.system ?? "");
      // The last answer repeats, so "never converges" is a script of one entry.
      const answer = answers[Math.min(call, answers.length - 1)];
      call++;
      return {
        object: opts.schema.parse(answer),
        usage: { provider: "scripted", model: "scripted-1", inputTokens: 100, outputTokens: 200 },
      };
    },
  };

  return { provider, prompts, systems };
}

const run = (
  scripted: Scripted,
  maxAttempts = 4,
  runTests?: (files: GoofBundleFiles) => Promise<ValidationProblem[]>
) =>
  generateGoof({
    provider: scripted.provider,
    example,
    description: "A randomly chosen viewer gets the mic.",
    maxAttempts,
    runTests,
  });

/**
 * A provider that throws before answering, on the calls named in `failOn` (1-based, counting
 * every call it receives). Everything else answers `working`.
 *
 * `LlmAnswerUnusableError` and not a plain `Error`, because the difference is the whole point:
 * one is a billed call whose answer could not be read, the other is a call that never ran.
 */
function throwingProvider(
  failOn: number[],
  error: (call: number) => Error = (call) =>
    new LlmAnswerUnusableError(`unusable answer on call ${call}`, {
      usage: {
        provider: "scripted",
        model: "scripted-1",
        inputTokens: 10,
        outputTokens: 20,
        cachedInputTokens: 5,
      },
      text: "{ partial",
    })
): { provider: LlmProvider; calls: () => number } {
  let call = 0;
  const provider: LlmProvider = {
    name: "scripted",
    real: false,
    model: "scripted-1",
    async generateText(_opts: GenerateTextOptions) {
      throw new Error("the pipeline should never ask for prose");
    },
    async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      call++;
      if (failOn.includes(call)) throw error(call);
      return {
        object: opts.schema.parse(working),
        usage: { provider: "scripted", model: "scripted-1", inputTokens: 100, outputTokens: 200 },
      };
    },
  };
  return { provider, calls: () => call };
}

/**
 * The failure mode this covers is a vendor that completes a call, bills for it, and returns
 * something unparseable. It cost a real generation a whole round before any of this existed:
 * the throw escaped the loop, so the round was never recorded and its tokens were never billed
 * to anyone — the one kind of failed round that left no evidence it had happened.
 */
describe("a round whose answer cannot be read", () => {
  test("is asked once more, without spending a round on it", async () => {
    const { provider, calls } = throwingProvider([1]);
    let retries = 0;

    const result = await generateGoof({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      maxAttempts: 3,
      onRetry: () => retries++,
    });

    assert.equal(result.ok, true, "the retry's answer is the round's answer");
    assert.equal(calls(), 2, "two calls were made");
    assert.equal(retries, 1);
    assert.equal(
      result.attempts.length,
      1,
      "and it is still one round — a hiccup must not eat the repair budget"
    );
  });

  /**
   * The retry used to re-send a byte-identical prompt, which is the same question asked twice.
   * The vendor's own guidance offers no structural fix — there is no strict-schema mode on this
   * model — so saying what went wrong is the whole of the available mitigation.
   */
  test("asks differently the second time, and only at the end of the prompt", async () => {
    const prompts: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      name: "scripted",
      real: false,
      model: "scripted-1",
      async generateText(_opts: GenerateTextOptions) {
        throw new Error("the pipeline should never ask for prose");
      },
      async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
        prompts.push(opts.prompt);
        if (++call === 1) {
          throw new LlmAnswerUnusableError("unusable", {
            usage: { provider: "scripted", model: "scripted-1", inputTokens: 1, outputTokens: 1 },
          });
        }
        return {
          object: opts.schema.parse(working),
          usage: { provider: "scripted", model: "scripted-1", inputTokens: 1, outputTokens: 1 },
        };
      },
    };

    await generateGoof({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      maxAttempts: 2,
    });

    assert.equal(prompts.length, 2);
    assert.notEqual(prompts[0], prompts[1], "asking the same thing again is not a strategy");
    assert.ok(
      prompts[1].startsWith(prompts[0]),
      "the correction is appended — anything earlier would invalidate the prefix cache that" +
        " serves ~98% of a round's input"
    );
    assert.ok(prompts[1].includes("could not be read as JSON"));
  });

  test("bills the discarded answer as part of the round that had to ask twice", async () => {
    const { provider } = throwingProvider([1]);
    const result = await generateGoof({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      maxAttempts: 3,
    });

    assert.equal(
      result.usage.inputTokens,
      110,
      "the answer that was thrown away was still paid for"
    );
    assert.equal(result.usage.outputTokens, 220);
    assert.equal(
      result.usage.cachedInputTokens,
      5,
      "a subset field survives the addition rather than being dropped"
    );
  });

  test("twice over becomes a recorded failed round, not an exception", async () => {
    const { provider, calls } = throwingProvider([1, 2, 3, 4, 5, 6]);
    const result = await generateGoof({
      provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      maxAttempts: 2,
    });

    assert.equal(result.ok, false);
    assert.equal(calls(), 4, "two rounds, each asking twice");
    assert.equal(result.attempts.length, 2, "both rounds are on the record");
    assert.equal(
      result.usage.inputTokens,
      40,
      "every billed call is accounted for, including the ones that produced nothing"
    );
    assert.ok(
      result.problems.some((problem) => problem.message.includes("could not be read")),
      "and the run says why it failed in terms the next round could act on"
    );
  });

  test("a failure that is not an unusable answer is never retried", async () => {
    const { provider, calls } = throwingProvider([1], () => new Error("402 Insufficient Balance"));

    await assert.rejects(
      generateGoof({
        provider,
        example,
        description: "A randomly chosen viewer gets the mic.",
        maxAttempts: 3,
      }),
      /Insufficient Balance/,
      "an exhausted balance is not a bad answer — it will fail identically next time"
    );
    assert.equal(calls(), 1, "and burning the remaining rounds against it helps nobody");
  });
});

describe("the repair loop", () => {
  test("a bundle that validates first time costs one call", async () => {
    const scripted = scriptedProvider([working]);
    const result = await run(scripted);

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 1);
    assert.equal(result.usage.calls, 1);
    assert.deepEqual(result.problems, []);
    assert.equal(result.name, "Viewer Spotlight");
  });

  test("a broken bundle is repaired and the run reports the repaired one", async () => {
    const scripted = scriptedProvider([broken, working]);
    const result = await run(scripted);

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 2);
    assert.equal(result.attempts[0].problems.length > 0, true);
    assert.deepEqual(result.attempts[1].problems, []);
    // Trimmed on the way in: whatever whitespace a model wraps a file in is not the file.
    assert.equal(result.files["logic.ts"], spotlight["logic.ts"].trim());
  });

  test("a repair round is shown the bundle and what is wrong with it", async () => {
    const scripted = scriptedProvider([broken, working]);
    await run(scripted);

    const repair = scripted.prompts[1];
    assert.match(repair, /Property 'nobody' does not exist/);
    assert.match(repair, /logic\.ts/);
    // The whole bundle goes back, not only the file that failed.
    assert.match(repair, /capabilities\.ts/);
    assert.match(repair, /state\.ts/);
  });

  test("the contract half of the prompt is identical across rounds, so it can be cached", async () => {
    const scripted = scriptedProvider([broken, working]);
    await run(scripted);

    assert.equal(scripted.systems.length, 2);
    assert.equal(scripted.systems[0], scripted.systems[1]);
  });

  test("a model that never converges stops at the cap", async () => {
    const scripted = scriptedProvider([broken]);
    const result = await run(scripted, 3);

    assert.equal(result.ok, false);
    assert.equal(result.attempts.length, 3);
    assert.equal(result.usage.calls, 3);
    assert.equal(result.problems.length > 0, true);
    // The closest miss is handed back rather than thrown away — it is what a streamer is
    // shown, and what the next round would start from.
    assert.match(result.files["logic.ts"], /nobody/);
  });

  test("every call is counted, including the ones that failed", async () => {
    const scripted = scriptedProvider([broken]);
    const result = await run(scripted, 3);

    assert.deepEqual(result.usage, {
      calls: 3,
      inputTokens: 300,
      outputTokens: 600,
      provider: "scripted",
      model: "scripted-1",
    });
  });
});

/**
 * The dynamic half of the gate.
 *
 * `runTests` is injected rather than imported — running a bundle means compiling it, and this
 * package executes nothing it generates — so a stub is the whole surface, and these are the
 * only tests that can say whether the pipeline actually consults it. Without them the branch
 * shipped unexercised, which is how a `tests` field absent from the answer schema went
 * unnoticed: every bundle reaching the runner had no tests, and a bundle with no tests is
 * reported clean.
 */
describe("a bundle's own tests are part of converging", () => {
  const failure: ValidationProblem[] = [
    { file: BUNDLE_TEST, line: 1, message: "the board cannot be marked" },
  ];

  test("a bundle the model returns carries its test file", async () => {
    const scripted = scriptedProvider([working]);
    const result = await run(scripted);

    assert.equal(
      result.files[BUNDLE_TEST],
      spotlight[BUNDLE_TEST].trim(),
      "the answer schema must have a channel for the file the prompt asks for"
    );
  });

  test("a bundle that typechecks but misbehaves is sent back for repair", async () => {
    const scripted = scriptedProvider([working, working]);
    let call = 0;
    const result = await run(scripted, 4, async () => (++call === 1 ? failure : []));

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 2, "the first bundle was valid and still not accepted");
    assert.deepEqual(result.attempts[0].problems, failure);
    assert.deepEqual(result.problems, []);
  });

  test("what the tests reported is what the repair round is shown", async () => {
    const scripted = scriptedProvider([working, working]);
    let call = 0;
    await run(scripted, 4, async () => (++call === 1 ? failure : []));

    assert.match(scripted.prompts[1], /the board cannot be marked/);
  });

  /**
   * Reporting "your tests did not run" next to the type error that stopped them is noise in
   * front of the thing to fix — and compiling a bundle that does not typecheck is not a thing
   * the runner can do anyway.
   */
  test("tests do not run while the static checks are still failing", async () => {
    const scripted = scriptedProvider([broken, working]);
    const seen: GoofBundleFiles[] = [];
    const result = await run(scripted, 4, async (files) => {
      seen.push(files);
      return [];
    });

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 2);
    assert.equal(seen.length, 1, "only the round that typechecked was run");
  });

  /** A goof that never passes its own tests is a failed run, not an accepted one. */
  test("tests that never pass stop at the cap like any other failure", async () => {
    const scripted = scriptedProvider([working]);
    const result = await run(scripted, 3, async () => failure);

    assert.equal(result.ok, false);
    assert.equal(result.attempts.length, 3, "a failing test costs a round, same as a type error");
    assert.equal(result.usage.calls, 3);
    assert.deepEqual(result.problems, failure);
  });

  /**
   * The honest default, and the reason it is worth asserting: a caller with no way to run a
   * bundle gets the static checks alone rather than a silent claim that the goof works.
   */
  test("a caller that cannot run bundles still gets the static checks", async () => {
    const scripted = scriptedProvider([broken, working]);
    const result = await run(scripted);

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 2);
  });
});

describe("the prompt", () => {
  const system = buildSystemPrompt(example);

  test("states the real contract, not a transcription of it", () => {
    // Straight out of the SDK's own doc comments — if these stop appearing, the surface has
    // stopped being derived from the packages and nobody would otherwise notice.
    assert.match(system, /interface GoofContext/);
    assert.match(system, /generateObject/);
    assert.match(system, /declare function SpeakingAvatar/);
    assert.match(system, /Resolve when this line has finished/);
  });

  test("shows the module the platform compiles against a bundle", () => {
    assert.match(system, /const _capabilities: GoofCapabilityManifest = capabilities;/);
  });

  test("shows one bundle that works, with the words that would have asked for it", () => {
    assert.match(system, /A randomly chosen viewer gets their name on stream/);
    assert.ok(system.includes(spotlight["logic.ts"].trim()));
  });

  /**
   * Asking for a file is only half of it — the other half is the answer schema having
   * somewhere to put it, which `answerFor` above holds to the same shape.
   */
  test("asks for the tests it shows an example of", () => {
    assert.match(system, new RegExp(`\\| \`${BUNDLE_TEST.replace(".", "\\.")}\``));
    assert.ok(
      system.includes(spotlight[BUNDLE_TEST].trim()),
      "the worked example's own test file is the model's only sample of the shape"
    );
  });

  test("is byte-identical for the same inputs", () => {
    assert.equal(buildSystemPrompt(example), system);
  });
});

/**
 * What the approved sentences do to a round.
 *
 * They are the half of the input a person actually read, so they have to reach the model on
 * every round — the first one and each repair after it. A repair prompt that dropped them
 * would let a bundle drift back toward a reading of the description that the streamer already
 * corrected, and nothing downstream would notice: the sentences are not in the files.
 */
describe("a run held to approved scenarios", () => {
  const approved = [
    { text: "rerolling before anyone has opted in selects nobody and says why", outward: false },
    { text: "a viewer who typed the join command can be spotlighted", outward: false },
  ];

  const runWith = (scripted: Scripted, scenarios = approved) =>
    generateGoof({
      provider: scripted.provider,
      example,
      description: "A randomly chosen viewer gets the mic.",
      scenarios,
      maxAttempts: 2,
    });

  test("the sentences reach the first round, and so does the rule that binds them to tests", async () => {
    const scripted = scriptedProvider([working]);
    await runWith(scripted);

    assert.match(scripted.prompts[0], /rerolling before anyone has opted in/);
    assert.match(scripted.prompts[0], /name it with that sentence exactly/);
  });

  test("they reach the repair round too", async () => {
    const scripted = scriptedProvider([broken, working]);
    await runWith(scripted);

    assert.equal(scripted.prompts.length, 2);
    assert.match(scripted.prompts[1], /rerolling before anyone has opted in/);
  });

  /**
   * The licence for posting under the streamer's account is a sentence they approved, so with
   * no such sentence the prompt says so outright rather than leaving it to the model's taste.
   */
  test("with nothing outward approved, the prompt forbids posting in chat", async () => {
    const scripted = scriptedProvider([working]);
    await runWith(scripted);

    assert.match(scripted.prompts[0], /must not declare `chat:send`/);
  });

  test("with an outward sentence approved, it says the sentence is the licence", async () => {
    const scripted = scriptedProvider([working]);
    await runWith(scripted, [{ text: "the winner is announced in chat", outward: true }]);

    assert.match(scripted.prompts[0], /the sentence is the licence for it/);
  });

  test("a run with no scenarios says nothing about them at all", async () => {
    const scripted = scriptedProvider([working]);
    await runWith(scripted, []);

    assert.doesNotMatch(scripted.prompts[0], /What it must do/);
  });

  /**
   * The static half of the gate, reached through the pipeline rather than called directly:
   * a bundle that validates on its own stops validating once it has sentences to answer to.
   */
  test("a bundle that answers none of the sentences does not converge", async () => {
    const scripted = scriptedProvider([working]);
    const result = await runWith(scripted, [
      { text: "restarting keeps who was spotlighted", outward: false },
    ]);

    assert.equal(result.ok, false);
    assert.match(
      result.problems.map((problem) => problem.message).join(" | "),
      /restarting keeps who was spotlighted/
    );
  });
});

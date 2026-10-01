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
import { codegenTools } from "../src/tools";
import type { ValidationProblem } from "../src/validate";
import { readBundle } from "./bundles";

/**
 * Invoke `lookup` against a representative name from each of the three source categories
 * (a method, a type, a component) and collect what it returns.
 *
 * The point is to assert "the contract is reachable through the tools" without coupling
 * the test to which specific SDK member the assertion names — picking one and letting
 * the tool dereference it is the v2 contract.
 */
function extractToolContracts(): { member: string; type: string; component: string } {
  const lookup = codegenTools.find((t) => t.name === "lookup");
  if (!lookup) throw new Error("codegenTools is missing the `lookup` tool");
  return {
    member: String(lookup.execute({ name: "tts.speak" })),
    type: String(lookup.execute({ name: "GoofContext" })),
    component: String(lookup.execute({ name: "SpeakingAvatar" })),
  };
}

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
 * **`logic.test.ts` is deliberately not in it**, and that is the shape of the change this
 * mirrors: the tests are written by an earlier call and handed to every round as fixed input,
 * so the round's answer has no field to return them in and cannot rewrite them. What a script
 * here can express is exactly what a model can answer with.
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
    caveats: [] as string[],
  };
}

const broken = answerFor({
  ...spotlight,
  "logic.ts": spotlight["logic.ts"].replace("state.get().selected", "state.get().nobody"),
});
/** A second, differently-broken answer — same shape of mistake, a different property name. */
const brokenDifferently = answerFor({
  ...spotlight,
  "logic.ts": spotlight["logic.ts"].replace("state.get().selected", "state.get().someone"),
});
const working = answerFor(spotlight);

/** What the tests call answers with, unless a test says otherwise: the real bundle's own file. */
const WRITTEN_TESTS = spotlight[BUNDLE_TEST].trim();

interface Scripted {
  provider: LlmProvider;
  /** Every user prompt sent, in order — the tests call first, then one per round. */
  prompts: string[];
  /** Only the prompts that asked for a bundle, so a round is `rounds[n]` whatever precedes it. */
  rounds: string[];
  systems: string[];
}

/**
 * Answers the tests call by the shape of the schema it was handed, and the rounds from the
 * script.
 *
 * Dispatch by shape rather than by call order, for the reason the runtime's own creation tests
 * learned twice: order works right up until a step is added in front of another, and then every
 * script silently answers the wrong question with a plausible value.
 */
function scriptedProvider(answers: object[], tests = WRITTEN_TESTS): Scripted {
  const prompts: string[] = [];
  const rounds: string[] = [];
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

      const wantsTests = opts.schema.safeParse({ tests });
      if (wantsTests.success) {
        return {
          object: wantsTests.data,
          usage: { provider: "scripted", model: "scripted-1", inputTokens: 10, outputTokens: 20 },
        };
      }

      rounds.push(opts.prompt);
      // The last answer repeats, so "never converges" is a script of one entry.
      const answer = answers[Math.min(call, answers.length - 1)];
      call++;
      return {
        object: opts.schema.parse(answer),
        usage: { provider: "scripted", model: "scripted-1", inputTokens: 100, outputTokens: 200 },
      };
    },
  };

  return { provider, prompts, rounds, systems };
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
/**
 * Pulls the `## The platform` block out of a system prompt — the bytes between that
 * heading and the next section, trimmed. The next section may be `## The testing
 * surface` (on `tests` / `reviseTests` shapes), `## A complete bundle` (worked example),
 * or `## SDK at a glance` (the cold-call name index introduced when the three read
 * tools merged into one). All four end markers end the platform block — the index is
 * its own thing the test does not care about.
 */
function extractPlatformBlock(system: string): string {
  const start = system.indexOf("## The platform");
  if (start === -1) throw new Error("no platform block in system prompt");
  const rest = system.slice(start + "## The platform".length);
  // End at the next `##` heading regardless of which one. The platform pointer + the
  // SDK index are the cacheable prefix; the worked example and testing surface follow.
  const end = rest.search(/\n## /);
  return (end === -1 ? rest : rest.slice(0, end)).trim();
}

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
      // The tests call is answered off to one side and never fails here: `failOn` counts the
      // rounds, which is what these tests are about.
      const wantsTests = opts.schema.safeParse({ tests: WRITTEN_TESTS });
      if (wantsTests.success) {
        return {
          object: wantsTests.data,
          usage: { provider: "scripted", model: "scripted-1", inputTokens: 10, outputTokens: 20 },
        };
      }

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
        const wantsTests = opts.schema.safeParse({ tests: WRITTEN_TESTS });
        if (wantsTests.success) {
          return {
            object: wantsTests.data,
            usage: { provider: "scripted", model: "scripted-1", inputTokens: 1, outputTokens: 1 },
          };
        }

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
      120,
      "the answer that was thrown away was still paid for, on top of the round and the" +
        " 10-token call that wrote the tests"
    );
    assert.equal(result.usage.outputTokens, 240);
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
      50,
      "every billed call is accounted for, including the four that produced nothing"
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
  test("a bundle that validates first time costs one round", async () => {
    const scripted = scriptedProvider([working]);
    const result = await run(scripted);

    assert.equal(result.ok, true);
    assert.equal(result.attempts.length, 1);
    assert.equal(result.usage.calls, 2, "the round, plus the call that wrote its tests");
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

    const repair = scripted.rounds[1];
    assert.match(repair, /Property 'nobody' does not exist/);
    assert.match(repair, /logic\.ts/);
    // The whole bundle goes back, not only the file that failed.
    assert.match(repair, /capabilities\.ts/);
    assert.match(repair, /state\.ts/);
  });

  test("the platform surface block is identical across rounds; the worked example and test surface are not", async () => {
    const scripted = scriptedProvider([broken, working]);
    await run(scripted);

    assert.equal(scripted.systems.length, 3, "the tests call and two rounds");

    // Each call shape has a different system prompt by design: tests / reviseTests
    // include the testing surface, bundleFirst includes the worked example, bundle
    // (round 1+) includes neither. What stays identical across all of them is the
    // platform-pointer block (the part that says "use the tools to fetch the SDK") —
    // the prefix cache can key on it, and the callShape-gated extras are added after.
    const blocks = scripted.systems.map((s) => extractPlatformBlock(s));
    assert.equal(
      new Set(blocks).size,
      1,
      "the platform block is identical across call shapes — it points at the tools, the" +
        " surface is fetched on demand"
    );
  });

  test("a model that repeats the same broken answer stops early, not at the cap", async () => {
    const scripted = scriptedProvider([broken]);
    const result = await run(scripted, 3);

    assert.equal(result.ok, false);
    // Round 2 fails on exactly what round 1 failed on — no round left could have answered
    // differently, so the loop does not spend round 3 asking the same question again.
    assert.equal(result.attempts.length, 2);
    assert.equal(result.stuck, true, "the second round changed nothing about the failure");
    assert.equal(result.usage.calls, 3, "two rounds, and the tests they were held to");
    assert.equal(result.problems.length > 0, true);
    // The closest miss is handed back rather than thrown away — it is what a streamer is
    // shown, and what the next round would start from.
    assert.match(result.files["logic.ts"], /nobody/);
  });

  test("a model whose mistakes keep changing still stops at the cap", async () => {
    const scripted = scriptedProvider([broken, brokenDifferently, broken]);
    const result = await run(scripted, 3);

    assert.equal(result.ok, false);
    // No two consecutive rounds report the same problems, so stagnation never trips and the
    // loop runs the full budget — the cap is still a real limit, not just a name for stagnation.
    assert.equal(result.stuck, false);
    assert.equal(result.attempts.length, 3);
    assert.equal(result.usage.calls, 4, "three rounds, and the tests they were held to");
  });

  test("every call is counted, including the ones that failed", async () => {
    const scripted = scriptedProvider([broken]);
    const result = await run(scripted, 3);

    assert.deepEqual(result.usage, {
      calls: 3,
      inputTokens: 210,
      outputTokens: 420,
      provider: "scripted",
      model: "scripted-1",
    });
  });
});

/**
 * A goof that picked Twitch, through the loop the way a neutral goof goes through it.
 *
 * The synthesized `__platform-contract.ts` loads `start` and the tests at the arity the goof
 * picked — and when that arity was not threaded here, a bundle written against
 * `GoofContext<State, "twitch">` failed validation every round on the contract file alone, with
 * no round able to fix it. A scripted run that answers with the real `curtain` bundle is that
 * regression as a free, deterministic test: it converges in one round, or the contract drifted
 * again.
 */
describe("a Twitch goof converges like any other", () => {
  const curtain = readBundle("curtain");

  test("the typed `GoofContext<State, \"twitch\">` bundle validates first time", async () => {
    const scripted = scriptedProvider([answerFor(curtain)], curtain[BUNDLE_TEST].trim());
    const result = await generateGoof({
      provider: scripted.provider,
      example,
      description: "An animated curtain drops over the stream when it fills up.",
      platforms: ["twitch"],
      maxAttempts: 4,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.problems, []);
    assert.equal(result.attempts.length, 1, "no repair round — the contract accepted it as-is");
  });

  test("the contract shown to the model matches what validation enforces", async () => {
    const scripted = scriptedProvider([answerFor(curtain)], curtain[BUNDLE_TEST].trim());
    await generateGoof({
      provider: scripted.provider,
      example,
      description: "An animated curtain drops over the stream when it fills up.",
      platforms: ["twitch"],
      maxAttempts: 4,
    });

    assert.match(scripted.systems[0], /GoofStart<typeof initialState, "twitch">/);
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

  test("the bundle carries the tests that were written for it", async () => {
    const scripted = scriptedProvider([working]);
    const result = await run(scripted);

    assert.equal(
      result.files[BUNDLE_TEST],
      WRITTEN_TESTS,
      "the file the earlier call wrote is the file the runner is handed"
    );
    assert.equal(result.tests.tests, WRITTEN_TESTS, "and the run says what it was held to");
  });

  /**
   * The rule the whole tests-first change rests on, and the reason it is structural rather than
   * an instruction in the prompt: a model told "your test failed" is under exactly the pressure
   * that makes weakening the test the easy answer.
   *
   * Scripted as a round that tries — its answer carries a `tests` field with a case that
   * asserts nothing. The schema has no such field, so it is dropped on the way in and the file
   * the earlier call wrote is what ends up in the bundle.
   */
  test("a repair round cannot answer with a different test file", async () => {
    const weakened = {
      ...working,
      tests: "const tests = [{ name: 'anything', async run() {} }];\nexport default tests;",
    };
    const scripted = scriptedProvider([weakened, weakened]);
    let call = 0;
    const result = await run(scripted, 4, async () => (++call === 1 ? failure : []));

    assert.equal(result.attempts.length, 2, "the first round failed its tests and was repaired");
    assert.equal(
      result.files[BUNDLE_TEST],
      WRITTEN_TESTS,
      "the test it was failing is the test it is still held to"
    );
    assert.ok(
      !result.files[BUNDLE_TEST].includes("anything"),
      "and nothing it tried to send back reached the bundle"
    );
  });

  /**
   * Shown once, as the thing to satisfy — not again among the sources it is being asked to
   * rewrite. A round handed its failing test file in the pile of files to fix will fix it.
   */
  test("a repair round is shown the tests as fixed input, not as one of its files", async () => {
    const scripted = scriptedProvider([working, working]);
    let call = 0;
    await run(scripted, 4, async () => (++call === 1 ? failure : []));

    const repair = scripted.rounds[1];
    assert.match(repair, /not yours to change/);
    assert.equal(
      repair.split(`// ${BUNDLE_TEST}`).length - 1,
      1,
      "the file appears exactly once in the prompt, in the section that forbids editing it"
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

    assert.match(scripted.rounds[1], /the board cannot be marked/);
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

  /**
   * A goof that never passes its own tests is a failed run, not an accepted one — and here the
   * bundle never changes either, so the same test failure repeats and the loop recognises it
   * has nothing left to try before burning the third round on a repeat of the second.
   */
  test("tests that never pass stop early, same as any other stuck round", async () => {
    const scripted = scriptedProvider([working]);
    const result = await run(scripted, 3, async () => failure);

    assert.equal(result.ok, false);
    assert.equal(result.attempts.length, 2, "the second round failed exactly like the first");
    assert.equal(result.stuck, true);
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
  // The "teaching" prompt — round 0 of a generation, where the worked example is the model
  // learning the shape of a bundle. Tests below assert things that are true of the prompt
  // only on this call shape, plus a couple of cross-shape ones (`extractSurfaceBlock`).
  const system = buildSystemPrompt(example, [], "bundleFirst");

  test("states the real contract, inlined", () => {
    // Under v2 the SDK surface is inlined in the system prompt — v1 behaviour,
    // restored after the v2-first-shot battery showed the surface-less prompt
    // wander on drafted scenarios + tests. The tools are mentioned alongside,
    // for narrow follow-ups the inlined surface does not cover.
    assert.match(system, /interface GoofContext/);
    assert.match(system, /declare function SpeakingAvatar/);
    assert.match(system, /lookup/);
  });

  test("the tools carry the contract, not the prompt", () => {
    // The contract comes from `codegenTools` — the AST walker derives it from the
    // packages. If `lookup` stops surfacing something the prompt used to inline, the
    // model has no way to find it; this is the test that catches that drift.
    const { member, type, component } = extractToolContracts();
    // `lookup` reaches SDK methods and returns their JSDoc + signature.
    assert.match(member, /speak\(text: string/);
    // The await contract — the doc comment on the await option — must reach the model
    // when it asks; that is what makes the awaited-call pattern buildable.
    assert.match(member, /opts\.await|Resolves when the speech has been dispatched/);
    // `lookup` covers named types in the SDK package.
    assert.match(type, /Everything a goof may do|GoofContext/);
    // `lookup` covers overlay components.
    assert.match(component, /An avatar that moves|export function SpeakingAvatar/);
  });

  test("shows the module the platform compiles against a bundle", () => {
    // The compile contract is still derived and inlined — `fileContract()` is unchanged.
    // This test stays; what changed is only the platform-surface section above.
    assert.match(system, /const _capabilities: GoofCapabilityManifest = capabilities;/);
  });

  test("shows one bundle that works, on every call shape", () => {
    // The worked example is the strongest signal in the prompt. v2 used to omit
    // it on `bundle` (repair rounds) on the theory that round 0 had been the
    // teaching moment — but a repair round that fails to converge is teaching
    // nothing, and round 2+ was working from a memory of round 1 rather than
    // from a reference. Restoring it on every shape is one prefix-cache miss
    // per repair loop rather than a worse repair.
    const teachingPrompt = buildSystemPrompt(example, [], "bundleFirst");
    assert.match(teachingPrompt, /A randomly chosen viewer gets their name on stream/);
    assert.ok(teachingPrompt.includes(spotlight["logic.ts"].trim()));

    const repairPrompt = buildSystemPrompt(example, [], "bundle");
    assert.ok(
      repairPrompt.includes("A randomly chosen viewer gets their name on stream"),
      "the worked example rides along on repair rounds — same shape as the teaching round"
    );
  });

  /**
   * The `polled` rule has to be in the prompt on every call shape that writes `controls.ts`.
   *
   * The type change alone is not enough: the flag is optional, so a model that never heard of
   * it produces a bundle that typechecks perfectly and leaves a streamer with a red
   * *"Nothing is listening"* on a working control. That is the exact failure Arthur hit on the
   * fullscreen-picture goof, and it is invisible to the validator — which is why the rule
   * lives in prose and is tested here.
   */
  test("the polled rule is on every shape that writes controls.ts", () => {
    for (const shape of ["bundleFirst", "bundle", "reviseTests"] as const) {
      const prompt = buildSystemPrompt(example, [], shape);
      assert.match(prompt, /polled/, `${shape} must teach the polled flag`);
      // Both halves, because the failure is picking the wrong one: a model told only that the
      // flag exists will mark every control polled and silence the dead-button warning.
      assert.match(
        prompt,
        /subscribe|handler/,
        `${shape} must still teach subscribing as the alternative`
      );
    }
  });

  test("asks for the tests it shows an example of, on the tests calls", () => {
    // The tests call shape carries the testing surface (the `GoofTestCase`
    // declaration block) so the model that writes `logic.test.ts` knows the
    // shape it's writing against. Bundle and bundleFirst do not — they
    // cannot edit the tests, so the surface is tokens they pay for and never
    // use. (The bundle calls *do* see the worked example's test file as part
    // of the example, but that is a different thing — a sample of the shape,
    // not the schema for the shape.)
    const testsPrompt = buildSystemPrompt(example, [], "tests");
    assert.match(testsPrompt, /## The testing surface/);
    assert.match(testsPrompt, /GoofTestCase<State/);

    const bundlePrompt = buildSystemPrompt(example, [], "bundle");
    assert.doesNotMatch(
      bundlePrompt,
      /## The testing surface/,
      "the bundle calls do not see the testing surface — they cannot edit the tests"
    );
  });

  test("is byte-identical for the same inputs", () => {
    // `bundleFirst` matches `bundle` for the same inputs now — every shape carries the
    // same surface, the same worked example, and the same scaffolding. The only thing
    // `callShape` still controls is whether the testing-surface section is in, which is
    // only relevant on `tests` and `reviseTests`.
    assert.equal(buildSystemPrompt(example, [], "bundleFirst"), system);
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

  test("the sentences reach the round that writes the code", async () => {
    const scripted = scriptedProvider([working]);
    await runWith(scripted);

    assert.match(scripted.rounds[0], /rerolling before anyone has opted in/);
  });

  /**
   * The binding between a sentence and a case name is made where the names are written, which
   * is one call earlier than the code. A round is only told the file is not its to change.
   */
  test("the rule that binds them to case names reaches the call that writes the tests", async () => {
    const scripted = scriptedProvider([working]);
    await runWith(scripted);

    assert.match(scripted.prompts[0], /name it with that sentence\nexactly/);
    assert.match(scripted.rounds[0], /not yours to change/);
  });

  test("they reach the repair round too", async () => {
    const scripted = scriptedProvider([broken, working]);
    await runWith(scripted);

    assert.equal(scripted.rounds.length, 2);
    assert.match(scripted.rounds[1], /rerolling before anyone has opted in/);
  });

  /**
   * The licence for posting under the streamer's account is a sentence they approved, so with
   * no such sentence the prompt says so outright rather than leaving it to the model's taste.
   */
  test("with nothing outward approved, the prompt forbids posting in chat", async () => {
    const scripted = scriptedProvider([working]);
    await runWith(scripted);

    assert.match(scripted.rounds[0], /must not declare `chat:send`/);
  });

  test("with an outward sentence approved, it says the sentence is the licence", async () => {
    const scripted = scriptedProvider([working]);
    await runWith(scripted, [{ text: "the winner is announced in chat", outward: true }]);

    assert.match(scripted.rounds[0], /the sentence is the licence for it/);
  });

  test("a run with no scenarios says nothing about them at all", async () => {
    const scripted = scriptedProvider([working]);
    await runWith(scripted, []);

    assert.doesNotMatch(scripted.rounds[0], /What it must do/);
  });

  /**
   * A sentence with no case named after it is reported on the result and does not fail the
   * run, which is the one place this moved to from validation. A round cannot fix a name in a
   * file it may not edit, so failing here would spend the whole budget on a quotation.
   */
  test("a sentence that never became a case name is reported, not failed", async () => {
    const scripted = scriptedProvider([working]);
    const result = await runWith(scripted, [
      { text: "restarting keeps who was spotlighted", outward: false },
    ]);

    assert.equal(result.ok, true);
    assert.deepEqual(
      result.tests.missing.map((scenario) => scenario.text),
      ["restarting keeps who was spotlighted"]
    );
  });
});

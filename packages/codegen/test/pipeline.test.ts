import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  LlmObjectCompletion,
  LlmProvider,
} from "@goofs/llm";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { generateGoof } from "../src/pipeline";
import { buildSystemPrompt, type WorkedExample } from "../src/prompt";

/**
 * The loop, against a provider that answers from a script.
 *
 * A model is not needed to test the thing around the model, and this is the part that has to
 * keep working for free: the repair loop is where a generation run spends a streamer's money,
 * and "does it stop" is not a question to answer by watching a bill. Scripted answers make
 * every path — converges, converges immediately, never converges — a deterministic test that
 * runs on a fresh checkout with no credentials.
 */

const GOOFS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "goofs");

function readBundle(slug: string): GoofBundleFiles {
  const dir = join(GOOFS_DIR, slug);
  const files: GoofBundleFiles = {};
  for (const name of readdirSync(dir)) {
    if (/\.(ts|tsx)$/.test(name)) files[name] = readFileSync(join(dir, name), "utf8");
  }
  return files;
}

const spotlight = readBundle("spotlight");
const example: WorkedExample = {
  description: "A randomly chosen viewer gets their name on stream and their messages spoken.",
  files: spotlight,
};

/** The answer shape `generateBundle` asks for, built from a bundle on disk. */
function answerFor(files: GoofBundleFiles) {
  return {
    name: "Viewer Spotlight",
    summary: "One viewer at a time gets the mic.",
    state: files["state.ts"],
    controls: files["controls.ts"],
    logic: files["logic.ts"],
    capabilities: files["capabilities.ts"],
    view: files["view.tsx"] ?? "",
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

const run = (scripted: Scripted, maxAttempts = 4) =>
  generateGoof({
    provider: scripted.provider,
    example,
    description: "A randomly chosen viewer gets the mic.",
    maxAttempts,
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

  test("is byte-identical for the same inputs", () => {
    assert.equal(buildSystemPrompt(example), system);
  });
});

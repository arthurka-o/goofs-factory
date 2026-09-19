import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { z } from "zod";
import {
  createFixtureProvider,
  readLlmProviderName,
  resolveLlmProvider,
  schemaFooter,
} from "../src/index";

const LLM_ENV = [
  "LLM_PROVIDER",
  "LLM_MODEL",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "MINIMAX_API_KEY",
];

const saved = new Map<string, string | undefined>();
for (const key of LLM_ENV) saved.set(key, process.env[key]);

afterEach(() => {
  for (const key of LLM_ENV) {
    const original = saved.get(key);
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
});

function clearEnv(): void {
  for (const key of LLM_ENV) delete process.env[key];
}

describe("provider resolution", () => {
  test("falls back to the fixture when no credentials exist", () => {
    clearEnv();
    assert.equal(readLlmProviderName(), "fixture");
    assert.equal(resolveLlmProvider().name, "fixture");
  });

  test("prefers a configured vendor over inference", () => {
    clearEnv();
    process.env.ANTHROPIC_API_KEY = "test-key";
    assert.equal(readLlmProviderName(), "anthropic");
  });

  test("an explicit name wins over whichever keys happen to be set", () => {
    clearEnv();
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.LLM_PROVIDER = "fixture";
    assert.equal(readLlmProviderName(), "fixture");
  });

  test("an unknown name fails loudly rather than silently degrading", () => {
    clearEnv();
    process.env.LLM_PROVIDER = "gpt5-turbo-max";
    assert.throws(() => readLlmProviderName(), /Unknown LLM_PROVIDER/);
  });

  /**
   * The case that keeps a fresh checkout working: asking for a paid vendor whose key is
   * absent degrades to the fixture instead of throwing at startup. `real` is how a caller
   * finds out, which is why the panel reads it rather than reading the env var.
   */
  test("a credentialed vendor with no key degrades to the fixture", () => {
    clearEnv();
    process.env.LLM_PROVIDER = "openai";
    const provider = resolveLlmProvider();
    assert.equal(provider.name, "fixture");
    assert.equal(provider.real, false);
  });

  test("infers deepseek from its key, and resolves it as a real vendor", () => {
    clearEnv();
    process.env.DEEPSEEK_API_KEY = "test-key";
    assert.equal(readLlmProviderName(), "deepseek");

    const provider = resolveLlmProvider();
    assert.equal(provider.name, "deepseek");
    assert.equal(provider.real, true);
    assert.equal(provider.model, "deepseek-chat", "the vendor's own default, not another's");
  });

  test("deepseek with no key degrades to the fixture like any other paid vendor", () => {
    clearEnv();
    process.env.LLM_PROVIDER = "deepseek";
    const provider = resolveLlmProvider();
    assert.equal(provider.name, "fixture");
    assert.equal(provider.real, false);
  });

  test("infers minimax from its key, and resolves it as a real vendor", () => {
    clearEnv();
    process.env.MINIMAX_API_KEY = "test-key";
    assert.equal(readLlmProviderName(), "minimax");

    const provider = resolveLlmProvider();
    assert.equal(provider.name, "minimax");
    assert.equal(provider.real, true);
    assert.equal(provider.model, "MiniMax-M3", "the vendor's own default, not another's");
  });

  test("minimax with no key degrades to the fixture like any other paid vendor", () => {
    clearEnv();
    process.env.LLM_PROVIDER = "minimax";
    const provider = resolveLlmProvider();
    assert.equal(provider.name, "fixture");
    assert.equal(provider.real, false);
  });

  /**
   * Adding a vendor must not change what an existing `.env` already resolves to — inference
   * appends rather than inserts. Someone who has been running on Anthropic keeps running on
   * Anthropic the day a DeepSeek key lands next to it.
   */
  test("a new vendor does not outrank one that was already inferred", () => {
    clearEnv();
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.DEEPSEEK_API_KEY = "test-key";
    assert.equal(readLlmProviderName(), "anthropic");
  });

  /**
   * `LLM_MODEL` is vendor-blind, so a leftover value is sent to whichever vendor is resolved.
   * Asserted rather than left implicit because it is the trap of switching vendors: the model
   * id below is not a DeepSeek model, and nothing here rejects it — the vendor does, at the
   * first call. Locking the behaviour in means the day it changes, it changes on purpose.
   */
  test("LLM_MODEL overrides the default whether or not it belongs to the vendor", () => {
    clearEnv();
    process.env.DEEPSEEK_API_KEY = "test-key";
    process.env.LLM_MODEL = "claude-sonnet-5";
    assert.equal(resolveLlmProvider().model, "claude-sonnet-5");
  });
});

describe("the fixture provider", () => {
  test("returns text and reports usage without any credentials", async () => {
    const provider = createFixtureProvider();
    const result = await provider.generateText({ system: "sys", prompt: "hello" });

    assert.ok(result.text.length > 0);
    assert.equal(result.usage.provider, "fixture");
    assert.ok(result.usage.inputTokens > 0, "the metering path must stay exercised for free");
    assert.ok(result.usage.outputTokens > 0);
  });

  /**
   * Determinism is the property that makes a rehearsal repeatable, so it is asserted rather
   * than assumed — "it broke when chat said something weird" is only actionable if the weird
   * thing comes back.
   */
  test("is deterministic per prompt, and varies across prompts", async () => {
    const provider = createFixtureProvider();
    const schema = z.object({ message: z.string() });

    const first = await provider.generateObject({ prompt: "goof: bingo", schema });
    const again = await provider.generateObject({ prompt: "goof: bingo", schema });
    const other = await provider.generateObject({ prompt: "goof: spotlight", schema });

    assert.equal(first.object.message, again.object.message);
    assert.notEqual(first.object.message, other.object.message);
  });

  test("satisfies a schema it has never seen", async () => {
    const provider = createFixtureProvider();
    const schema = z.object({
      name: z.string(),
      score: z.number().min(3),
      tags: z.array(z.string()),
      ok: z.boolean(),
      mode: z.enum(["a", "b"]),
      maybe: z.string().optional(),
      nested: z.object({ deep: z.array(z.number()) }),
    });

    // safeParse inside the provider means a shape it cannot build throws here rather than
    // surfacing as a confusing type error in a caller that trusted the contract.
    const { object } = await provider.generateObject({ prompt: "anything", schema });

    assert.equal(schema.safeParse(object).success, true);
    assert.ok(object.score >= 3, "declared constraints are respected, not just the types");
    assert.ok(["a", "b"].includes(object.mode));
    assert.ok(object.maybe !== undefined, "optional fields are filled, so they stay tested");
  });

  /**
   * Upper bounds, not just lower ones. This was a real gap: `minimum` was honoured and
   * `maximum` was not, so the fixture threw on any schema with a ceiling — which every
   * "pick between 2 and 8 players" goof schema has. It surfaced from `llm-probe`, whose whole
   * job is to run the same shapes a goof declares, and it is the kind of gap that would
   * otherwise be found by a generated bundle at M6 failing against the *free* provider.
   */
  test("satisfies bounded numbers, arrays, and strings", async () => {
    const provider = createFixtureProvider();
    const schema = z.object({
      players: z.number().int().min(2).max(8),
      ratio: z.number().gt(0).lt(1),
      exactlyTwo: z.array(z.string()).min(2).max(2),
      short: z.string().max(4),
      padded: z.string().min(40),
    });

    const { object } = await provider.generateObject({ prompt: "bounded", schema });

    assert.equal(schema.safeParse(object).success, true);
    assert.ok(Number.isInteger(object.players));
    assert.equal(object.exactlyTwo.length, 2);
  });

  /**
   * A bound the fixture cannot meet must throw here rather than return something the caller
   * then rejects — the same contract the schema-satisfaction test asserts from the other side.
   */
  test("refuses loudly when a schema cannot be satisfied at all", async () => {
    const provider = createFixtureProvider();
    const impossible = z.object({ n: z.number().min(10).max(5) });

    await assert.rejects(
      () => provider.generateObject({ prompt: "impossible", schema: impossible }),
      /could not build a value matching the requested schema/
    );
  });

  test("reports itself as not real, so nothing can claim generation works", () => {
    assert.equal(createFixtureProvider().real, false);
  });
});

/**
 * The role exists so a caller can ask for the *cheap job* without naming a vendor's model —
 * nothing above this package may say a model id. What is worth pinning is the fallthrough: an
 * unset `LLM_MODEL_DRAFT` has to leave every call exactly where it was, or introducing the role
 * silently repoints a deployment that never opted in.
 */
describe("resolving a provider for a role", () => {
  const saved = { model: process.env.LLM_MODEL, gate: process.env.LLM_MODEL_DRAFT };
  const restore = () => {
    for (const [key, value] of [["LLM_MODEL", saved.model], ["LLM_MODEL_DRAFT", saved.gate]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  test("drafting uses its own model when one is set", () => {
    process.env.LLM_PROVIDER = "deepseek";
    process.env.DEEPSEEK_API_KEY = "test-key";
    process.env.LLM_MODEL = "big-model";
    process.env.LLM_MODEL_DRAFT = "small-model";

    assert.equal(resolveLlmProvider().model, "big-model");
    assert.equal(resolveLlmProvider("draft").model, "small-model");
    restore();
  });

  test("and the same model as everything else when one is not", () => {
    process.env.LLM_PROVIDER = "deepseek";
    process.env.DEEPSEEK_API_KEY = "test-key";
    process.env.LLM_MODEL = "big-model";
    delete process.env.LLM_MODEL_DRAFT;

    assert.equal(
      resolveLlmProvider("draft").model,
      "big-model",
      "an unset override must not repoint a deployment that never asked for a second model"
    );
    restore();
  });
});

/**
 * Where the schema is stated, on the vendors that have to be told it in words.
 *
 * This is a caching decision wearing a formatting decision's clothes. A vendor with no
 * constrained decoding gets driven in plain JSON mode, and left to the SDK that means the
 * schema arrives as the *first* system message — so the request's leading bytes, the only thing
 * a prefix cache keys on, are whatever shape this particular call wants. Two calls sharing a
 * 16.5k system prompt then share none of it.
 *
 * Measured: a cold generation's repair-shaped round cached 0 tokens with the schema leading and
 * 8,064 with it moved to the tail, sourced from the tests call 40 seconds earlier under a
 * different schema. So the rule this asserts is worth about a cent per cold generation, and it
 * is the kind of rule a tidy-minded edit silently undoes.
 */
describe("the schema a prompt-injected vendor is told to answer in", () => {
  const schema = z.object({
    tests: z.string().describe("The contents of logic.test.ts."),
    count: z.number().int(),
  });

  test("goes at the very end, after everything two calls might share", () => {
    const footer = schemaFooter(schema);
    const prompt = "Write the bundle for this goof." + footer;

    assert.ok(prompt.endsWith(footer), "anything after it would be uncacheable bytes in front");
    assert.ok(footer.startsWith("\n\n"), "and it is appended rather than woven in");
  });

  test("carries the field descriptions, which are what the model actually reads", () => {
    assert.match(schemaFooter(schema), /The contents of logic\.test\.ts\./);
  });

  test("is valid JSON, since a malformed schema is worse than none", () => {
    const json = schemaFooter(schema).split("\n").at(-1)!;
    const parsed = JSON.parse(json);

    assert.deepEqual(parsed.required, ["tests", "count"]);
    assert.equal(parsed.properties.count.type, "integer");
  });
});

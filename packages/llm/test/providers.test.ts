import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { z } from "zod";
import {
  createFixtureProvider,
  readLlmProviderName,
  resolveLlmProvider,
  resolveLlmVendor,
  schemaFooter,
} from "../src/index";

const LLM_ENV = [
  "LLM_PROVIDER",
  "LLM_MODEL",
  "LLM_MODEL_DRAFT",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "MINIMAX_API_KEY",
];

const saved = new Map(LLM_ENV.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of LLM_ENV) {
    const original = saved.get(key);
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
});

/** No credentials and no configuration: what a fresh checkout looks like. */
function clearEnv(): void {
  for (const key of LLM_ENV) delete process.env[key];
}

describe("resolving a vendor", () => {
  test("falls back to the fixture when no credentials exist", () => {
    clearEnv();
    assert.equal(readLlmProviderName(), "fixture");
    assert.equal(resolveLlmProvider().real, false);
  });

  test("an explicit name wins over whichever keys happen to be set, and an unknown one fails loudly", () => {
    clearEnv();
    process.env.ANTHROPIC_API_KEY = "test-key";
    assert.equal(readLlmProviderName(), "anthropic");

    process.env.LLM_PROVIDER = "fixture";
    assert.equal(readLlmProviderName(), "fixture");

    process.env.LLM_PROVIDER = "gpt5-turbo-max";
    assert.throws(() => readLlmProviderName(), /Unknown LLM_PROVIDER/);
  });

  /**
   * The case that keeps a fresh checkout working: a paid vendor whose key is absent degrades
   * rather than throwing at startup, and `real` is how a caller finds out — which is why the panel
   * reads that rather than the env var.
   */
  test("a credentialed vendor with no key degrades to the fixture", () => {
    clearEnv();
    process.env.LLM_PROVIDER = "openai";
    assert.equal(resolveLlmProvider().real, false);
    assert.equal(resolveLlmVendor().real, false);
  });

  test("a vendor resolves as real, under its own default model, in both faces", () => {
    clearEnv();
    process.env.DEEPSEEK_API_KEY = "test-key";

    const provider = resolveLlmProvider();
    assert.equal(provider.name, "deepseek");
    assert.equal(provider.real, true);
    assert.equal(provider.model, "deepseek-chat", "the vendor's own default, not another's");

    const vendor = resolveLlmVendor();
    assert.equal(vendor.name, provider.name);
    assert.equal(vendor.model, provider.model);
    assert.ok(vendor.languageModel !== undefined);
    // Measured, not assumed: DeepSeek answers a structured request in text, so it has to be told
    // the schema, and it is told at the tail of the prompt.
    assert.equal(vendor.answer, "json");
    assert.ok(vendor.schemaFooter !== undefined);
  });

  /**
   * The role exists so a caller can ask for the cheap *job* without naming a vendor's model. What
   * is worth pinning is the fallthrough: an unset override must leave a deployment that never
   * opted in exactly where it was.
   */
  test("a role picks another model of the same vendor, and only when one is set", () => {
    clearEnv();
    process.env.LLM_PROVIDER = "deepseek";
    process.env.DEEPSEEK_API_KEY = "test-key";
    process.env.LLM_MODEL = "big-model";

    assert.equal(resolveLlmVendor().model, "big-model");
    assert.equal(resolveLlmVendor("draft").model, "big-model");

    process.env.LLM_MODEL_DRAFT = "small-model";
    assert.equal(resolveLlmVendor().model, "big-model");
    assert.equal(resolveLlmVendor("draft").model, "small-model");
  });

  /**
   * `LLM_MODEL` is vendor-blind, so a leftover value is sent to whichever vendor is resolved. It
   * is the trap of switching vendors, and it fails at the first call rather than silently.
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
    const result = await createFixtureProvider().generateText({ system: "sys", prompt: "hello" });

    assert.ok(result.text.length > 0);
    assert.equal(result.usage.provider, "fixture");
    assert.ok(result.usage.inputTokens > 0, "the metering path must stay exercised for free");
  });

  /** Determinism is what makes a rehearsal repeatable: the weird thing has to come back. */
  test("is deterministic per prompt, and varies across prompts", async () => {
    const provider = createFixtureProvider();
    const schema = z.object({ message: z.string() });

    const first = await provider.generateObject({ prompt: "goof: bingo", schema });
    const again = await provider.generateObject({ prompt: "goof: bingo", schema });
    const other = await provider.generateObject({ prompt: "goof: spotlight", schema });

    assert.equal(first.object.message, again.object.message);
    assert.notEqual(first.object.message, other.object.message);
  });

  /**
   * Bounds in both directions, because honouring only `minimum` once made the fixture throw on any
   * schema with a ceiling — which every "pick between 2 and 8 players" goof schema has.
   */
  test("satisfies a schema it has never seen, constraints included", async () => {
    const provider = createFixtureProvider();
    const schema = z.object({
      name: z.string(),
      players: z.number().int().min(2).max(8),
      ratio: z.number().gt(0).lt(1),
      exactlyTwo: z.array(z.string()).min(2).max(2),
      short: z.string().max(4),
      padded: z.string().min(40),
      mode: z.enum(["a", "b"]),
      maybe: z.string().optional(),
      nested: z.object({ deep: z.array(z.number()) }),
    });

    const { object } = await provider.generateObject({ prompt: "anything", schema });

    assert.equal(schema.safeParse(object).success, true);
    assert.ok(Number.isInteger(object.players) && object.players >= 2 && object.players <= 8);
    assert.equal(object.exactlyTwo.length, 2);
    assert.ok(object.maybe !== undefined, "optional fields are filled, so they stay tested");
  });

  test("refuses loudly when a schema cannot be satisfied at all", async () => {
    const impossible = z.object({ n: z.number().min(10).max(5) });

    await assert.rejects(
      () => createFixtureProvider().generateObject({ prompt: "impossible", schema: impossible }),
      /could not build a value matching the requested schema/
    );
  });
});

/**
 * Where the schema is stated, on the vendors that have to be told it in words. This is a caching
 * decision wearing a formatting decision's clothes: a prefix cache keys on leading bytes, so a
 * schema inserted earlier pushes each call's own bytes in front of the ones two calls share.
 */
describe("the schema a prompt-injected vendor is told to answer in", () => {
  const schema = z.object({
    tests: z.string().describe("The contents of logic.test.ts."),
    count: z.number().int(),
  });

  test("goes at the very end, and carries the field descriptions the model reads", () => {
    const footer = schemaFooter(schema);
    const prompt = "Write the bundle for this goof." + footer;

    assert.ok(prompt.endsWith(footer));
    assert.ok(footer.startsWith("\n\n"), "appended rather than woven in");
    assert.match(footer, /The contents of logic\.test\.ts\./);
  });

  test("is valid JSON, since a malformed schema is worse than none", () => {
    const parsed = JSON.parse(schemaFooter(schema).split("\n").at(-1)!);

    assert.deepEqual(parsed.required, ["tests", "count"]);
    assert.equal(parsed.properties.count.type, "integer");
  });
});

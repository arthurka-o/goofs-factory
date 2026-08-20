import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { z } from "zod";
import {
  createFixtureProvider,
  readLlmProviderName,
  resolveLlmProvider,
} from "../src/index";

const LLM_ENV = ["LLM_PROVIDER", "LLM_MODEL", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"];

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

  test("reports itself as not real, so nothing can claim generation works", () => {
    assert.equal(createFixtureProvider().real, false);
  });
});

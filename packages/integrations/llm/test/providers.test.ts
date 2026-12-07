import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { z } from "zod";
import { createDeepSeekProvider, createFixtureProvider, readLlmProviderName, resolveLlmProvider, resolveLlmVendor, schemaFooter } from "../src/index";

const LLM_ENV = ["LLM_PROVIDER", "LLM_MODEL", "LLM_MODEL_DRAFT", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "DEEPSEEK_API_KEY", "MINIMAX_API_KEY"];
const saved = new Map(LLM_ENV.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** No credentials and no configuration: what a fresh checkout looks like. */
const clearEnv = () => LLM_ENV.forEach((key) => delete process.env[key]);

/**
 * Setting LLM_PROVIDER alone does not make a vendor real: without its key it still degrades to the fixture.
 * Check `real`, not the env var.
 */
test("no credentials, and a vendor with no key, degrade to the fixture in both faces", () => {
  clearEnv();
  assert.equal(readLlmProviderName(), "fixture");
  assert.equal(resolveLlmProvider().real, false);

  process.env.LLM_PROVIDER = "openai";
  assert.equal(resolveLlmProvider().real, false);
  assert.equal(resolveLlmVendor().real, false);
  assert.equal(resolveLlmVendor().languageModel, undefined, "there is no model to drive a tool loop with");
});

test("an explicit name wins over whichever keys are set, and an unknown one fails loudly", () => {
  clearEnv();
  process.env.ANTHROPIC_API_KEY = "test-key";
  assert.equal(readLlmProviderName(), "anthropic");

  process.env.LLM_PROVIDER = "fixture";
  assert.equal(readLlmProviderName(), "fixture");

  process.env.LLM_PROVIDER = "gpt5-turbo-max";
  assert.throws(() => readLlmProviderName(), /Unknown LLM_PROVIDER/);
});

test("a vendor resolves as real under its own default model, and says how it answers", () => {
  clearEnv();
  process.env.DEEPSEEK_API_KEY = "test-key";

  const provider = resolveLlmProvider();
  assert.equal(provider.name, "deepseek");
  assert.equal(provider.real, true);
  assert.equal(provider.model, "deepseek-chat", "the vendor's own default, not another's");

  const vendor = resolveLlmVendor();
  assert.equal(vendor.model, provider.model);
  assert.ok(vendor.languageModel !== undefined);
  // Measured, not assumed: DeepSeek answers a structured request in text, so it has to be told the
  // schema — at the tail of the prompt, where it does not cost a cache hit.
  assert.equal(vendor.answer, "json");
  assert.ok(vendor.schemaFooter !== undefined);
});

/** A role names a job, not a model; an unset role override must fall back to the default model, leaving the global override untouched. */
test("a role picks another model of the same vendor, and only when one is set", () => {
  clearEnv();
  process.env.DEEPSEEK_API_KEY = "test-key";
  process.env.LLM_MODEL = "big-model";

  assert.equal(resolveLlmVendor().model, "big-model");
  assert.equal(resolveLlmVendor("draft").model, "big-model");

  process.env.LLM_MODEL_DRAFT = "small-model";
  assert.equal(resolveLlmVendor().model, "big-model");
  assert.equal(resolveLlmVendor("draft").model, "small-model");
});

/** Determinism is what makes a rehearsal repeatable: the weird thing has to come back. */
test("the fixture is deterministic per prompt, and satisfies a schema it has never seen", async () => {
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

  const first = await provider.generateObject({ prompt: "goof: bingo", schema });
  const again = await provider.generateObject({ prompt: "goof: bingo", schema });
  const other = await provider.generateObject({ prompt: "goof: spotlight", schema });

  assert.equal(first.object.name, again.object.name);
  assert.notEqual(first.object.name, other.object.name);
  // Bounds in both directions: honouring only `minimum` once made the fixture throw on any schema
  // with a ceiling, which every "pick between 2 and 8 players" goof schema has.
  assert.equal(schema.safeParse(first.object).success, true);
  assert.ok(Number.isInteger(first.object.players) && first.object.players >= 2);
  assert.equal(first.object.exactlyTwo.length, 2);
  assert.ok(first.object.maybe !== undefined, "optional fields are filled, so they stay tested");
  assert.ok(first.usage.inputTokens > 0, "the metering path must stay exercised for free");
});

test("the fixture refuses loudly when a schema cannot be satisfied at all", async () => {
  const impossible = z.object({ n: z.number().min(10).max(5) });

  await assert.rejects(
    () => createFixtureProvider().generateObject({ prompt: "impossible", schema: impossible }),
    /could not build a value matching the requested schema/
  );
});

/** A prefix cache keys on leading bytes, so the schema goes last: inserting it earlier pushes each call's own bytes ahead of the shared ones. */
test("the schema a prompt-injected vendor is told to answer in goes at the very end", () => {
  const schema = z.object({
    tests: z.string().describe("The contents of logic.test.ts."),
    count: z.number().int(),
  });
  const footer = schemaFooter(schema);

  assert.ok(("Write the bundle." + footer).endsWith(footer));
  assert.ok(footer.startsWith("\n\n"), "appended rather than woven in");
  assert.match(footer, /The contents of logic\.test\.ts\./);

  const parsed = JSON.parse(footer.split("\n").at(-1)!);
  assert.deepEqual(parsed.required, ["tests", "count"]);
  assert.equal(parsed.properties.count.type, "integer");
});

/* No vendor key may be set here: a test that reached a real model would spend money and answer differently every run. */
async function bodiesSent(...calls: (() => Promise<unknown>)[]): Promise<Record<string, unknown>[]> {
  const sent: Record<string, unknown>[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    sent.push(JSON.parse(init?.body ?? "{}"));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  try {
    for (const call of calls) {
      try {
        await call();
      } catch {
        // The stubbed vendor cannot answer, so the call fails — after the body was captured.
      }
    }
  } finally {
    globalThis.fetch = original;
  }
  return sent;
}

/** All four vendors send the request through the same `ai` call shape, so one provider's captured body covers every vendor. */
test("the temperature a caller asks for is the temperature the vendor is asked for", async () => {
  clearEnv();
  process.env.DEEPSEEK_API_KEY = "test-key";
  const provider = createDeepSeekProvider("deepseek-chat");
  const schema = z.object({ line: z.string() });

  const sent = await bodiesSent(
    () => provider.generateText({ prompt: "a prompt", temperature: 0.2 }),
    () => provider.generateText({ prompt: "a prompt" }),
    () => provider.generateObject({ prompt: "a prompt", schema, temperature: 0.2, maxOutputTokens: 256 })
  );

  assert.equal(sent.length, 3);
  assert.equal(sent[0].temperature, 0.2, "the temperature did not reach the request");
  assert.equal(
    "temperature" in sent[1],
    false,
    "an unasked-for temperature is absent, so the vendor's own default is what answers"
  );
  assert.equal(sent[2].temperature, 0.2, "the structured path dropped it too");
  assert.equal(sent[2].max_tokens, 256, "and the ceiling reached the request");
});

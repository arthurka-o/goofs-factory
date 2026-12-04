import assert from "node:assert/strict";
import { test } from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { schemaFooter, type LlmVendor } from "@goofs/llm";
import { z } from "zod";
import { AnswerUnusableError, createModel } from "../src/model";
import type { ChatRequest, CompleteRequest, RunEvent, Tool } from "../src/ports";

/** One scripted model response. Taken from the mock's own type: `ai` does not export the SDK's. */
type Turn = Extract<
  NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>["doGenerate"],
  unknown[]
>;

const tokens = (input: number, output: number, cached = 0, reasoning = 0) => ({
  inputTokens: { total: input, noCache: input - cached, cacheRead: cached, cacheWrite: 0 },
  outputTokens: { total: output, text: output - reasoning, reasoning },
});

const says = (text: string, output = 5): Turn[number] => ({
  content: [{ type: "text", text }],
  finishReason: { unified: "stop", raw: "stop" },
  usage: tokens(10, output, 3, 2),
  warnings: [],
});

const calls = (name: string, input: unknown, output = 5): Turn[number] => ({
  content: [{ type: "tool-call", toolCallId: `id-${name}`, toolName: name, input: JSON.stringify(input) }],
  finishReason: { unified: "tool-calls", raw: "tool_calls" },
  usage: tokens(10, output, 3, 2),
  warnings: [],
});

function scripted(turns: Turn, over: Partial<LlmVendor> = {}) {
  const languageModel = new MockLanguageModelV4({ doGenerate: turns });
  const vendor: LlmVendor = {
    name: "test",
    model: "test-model",
    real: true,
    languageModel,
    reasoning: () => undefined,
    answer: "tool",
    ...over,
  };
  return { vendor, sent: languageModel.doGenerateCalls };
}

const schema = z.object({ name: z.string() });
const caps = { output: 100, steps: 4, reasoning: "high" } as const;
const signal = new AbortController().signal;

const complete = (over: Partial<CompleteRequest<typeof schema>> = {}): CompleteRequest<typeof schema> => ({
  system: "sys",
  prompt: "build it",
  schema,
  tools: [],
  caps,
  signal,
  emit: () => {},
  turn: 2,
  ...over,
});

const chat = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  system: "sys",
  messages: [{ role: "user", content: "hi" }],
  tools: [],
  caps,
  signal,
  emit: () => {},
  turn: 1,
  ...over,
});

const lookup: Tool = {
  name: "lookup",
  description: "Look a name up.",
  inputSchema: z.object({ name: z.string() }),
  execute: (args) => `${(args as { name: string }).name}: a box`,
};

/** Tool rows, with the one field that is a measurement rather than a fact zeroed. */
const rows = (events: RunEvent[]) =>
  events.map((event) =>
    event.kind === "tool" && event.phase === "result" ? { ...event, ms: 0 } : event
  );

/** The words of the last message sent, which is the caller's prompt. */
const promptOf = (call: { prompt: unknown }): string =>
  ((call.prompt as { content?: { text?: string }[] }[]).at(-1)?.content ?? [])
    .map((part) => part.text ?? "")
    .join("");

test("with tools, the answer is the one submit_answer call, and the model may look things up first", async () => {
  const { vendor, sent } = scripted([
    calls("lookup", { name: "overlay" }),
    calls("submit_answer", { name: "spotlight" }, 7),
  ]);
  const events: RunEvent[] = [];
  const { object, usage } = await createModel(vendor).complete(
    complete({ tools: [lookup], emit: (event) => events.push(event) })
  );

  assert.deepEqual(object, { name: "spotlight" });
  assert.equal(sent.length, 2, "the loop ended on the answer, not on the step ceiling");
  assert.deepEqual(rows(events), [
    { kind: "tool", turn: 2, name: "lookup", phase: "call", args: { name: "overlay" } },
    { kind: "tool", turn: 2, name: "lookup", phase: "result", ok: true, result: "overlay: a box", ms: 0 },
  ]);
  // Two steps, each 10 in / 5 out with 3 cached and 2 thinking: the subsets are summed alongside
  // the counts they are part of, and the model is the one the response named.
  assert.deepEqual(usage, {
    provider: "test",
    model: "mock-model-id",
    inputTokens: 20,
    outputTokens: 12,
    cachedInputTokens: 6,
    reasoningTokens: 4,
    latencyMs: usage.latencyMs,
  });
  assert.ok(typeof usage.latencyMs === "number" && usage.latencyMs >= 0);
});

test("a tool that throws still leaves its row, and the model is told", async () => {
  const { vendor } = scripted([
    calls("lookup", { name: "overlay" }),
    calls("submit_answer", { name: "spotlight" }),
  ]);
  const events: RunEvent[] = [];
  const broken: Tool = {
    ...lookup,
    execute: () => {
      throw new Error("no such name");
    },
  };
  const { object } = await createModel(vendor).complete(
    complete({ tools: [broken], emit: (event) => events.push(event) })
  );

  assert.deepEqual(object, { name: "spotlight" }, "a failed lookup is the model's problem, not the call's");
  assert.deepEqual(rows(events)[1], {
    kind: "tool",
    turn: 2,
    name: "lookup",
    phase: "result",
    ok: false,
    error: "no such name",
    ms: 0,
  });
});

test("with no tools, the answer is a plain structured-output call under the output cap", async () => {
  const { vendor, sent } = scripted([says(JSON.stringify({ name: "spotlight" }))]);
  const { object } = await createModel(vendor).complete(complete());

  assert.deepEqual(object, { name: "spotlight" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].maxOutputTokens, caps.output);
});

test("a vendor that answers in text is told the schema at the tail of the prompt", async () => {
  const { vendor, sent } = scripted([says(JSON.stringify({ name: "spotlight" }))], {
    answer: "json",
    schemaFooter,
  });
  const { object } = await createModel(vendor).complete(complete());

  assert.deepEqual(object, { name: "spotlight" });
  assert.ok(
    promptOf(sent[0]).endsWith(schemaFooter(schema)),
    "anything after it would be uncacheable bytes in front"
  );
});

test("a vendor's own reasoning default wins over the stage's", async () => {
  const { vendor, sent } = scripted([says(JSON.stringify({ name: "spotlight" }))], {
    reasoning: (effort) => ({ test: { effort } }),
    reasoningDefault: "none",
  });
  await createModel(vendor).complete(complete());

  assert.deepEqual(sent[0].providerOptions, { test: { effort: "none" } });
});

test("an unusable answer is asked once more with the note, and both attempts are billed", async () => {
  const { vendor, sent } = scripted([
    says("I would rather chat"),
    calls("submit_answer", { name: "spotlight" }),
  ]);
  const { object, usage } = await createModel(vendor).complete(
    complete({ tools: [lookup], retryNote: "Answer in the schema." })
  );

  assert.deepEqual(object, { name: "spotlight" });
  assert.ok(promptOf(sent[1]).endsWith("Answer in the schema."));
  assert.equal(usage.outputTokens, 10, "the wasted first answer is not free");
});

test("arguments that do not fit the schema are unusable, and a second failure throws", async () => {
  const { vendor } = scripted([
    calls("submit_answer", { name: 42 }),
    calls("submit_answer", { name: 42 }),
  ]);
  const error = await createModel(vendor)
    .complete(complete({ tools: [lookup] }))
    .catch((err: unknown) => err);

  assert.ok(error instanceof AnswerUnusableError);
  assert.equal(error.text, JSON.stringify({ name: 42 }), "the raw answer is the only evidence of why");
  assert.equal(error.usage.outputTokens, 10);
});

test("a chat turn returns every step's messages, the final text and the tool rows", async () => {
  const { vendor } = scripted([calls("lookup", { name: "overlay" }), says("done")]);
  const events: RunEvent[] = [];
  const turn = await createModel(vendor).chat(
    chat({ tools: [lookup], emit: (event) => events.push(event) })
  );

  assert.equal(turn.text, "done");
  assert.equal(turn.steps, 2);
  assert.equal(turn.stopped, "model");
  assert.deepEqual(
    turn.messages.map((message) => message.role),
    ["assistant", "tool", "assistant"],
    "the tool call and its result are part of what the next turn sees"
  );
  assert.equal(events.length, 2);
});

test("a turn says which condition ended its loop", async () => {
  const stop = async (turns: Turn, over: Partial<ChatRequest>) =>
    (await createModel(scripted(turns).vendor).chat(chat(over))).stopped;

  assert.equal(await stop([calls("lookup", {}), says("done")], { tools: [lookup] }), "model");
  assert.equal(
    await stop([calls("lookup", {}), calls("lookup", {})], { tools: [lookup], caps: { ...caps, steps: 2 } }),
    "steps"
  );
  assert.equal(
    await stop([calls("lookup", {}), calls("lookup", {})], {
      tools: [lookup],
      caps: { ...caps, steps: 10, totalOutput: 8 },
    }),
    "budget"
  );
});

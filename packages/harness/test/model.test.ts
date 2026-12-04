import assert from "node:assert/strict";
import { test } from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { schemaFooter, type LlmVendor } from "@goofs/llm";
import { z } from "zod";
import { AnswerUnusableError, createModel } from "../src/model";
import type { ChatRequest, CompleteRequest, RunEvent, Tool } from "../src/ports";

/** One scripted model response, in the shape the SDK's mock takes. `ai` does not export that type. */
type Turn = Extract<NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>["doGenerate"], unknown[]>;

/** Every step is 10 tokens in, 3 of them cached, and `output` out with 2 of them thinking. */
const tokens = (output: number) => ({
  inputTokens: { total: 10, noCache: 7, cacheRead: 3, cacheWrite: 0 },
  outputTokens: { total: output, text: output - 2, reasoning: 2 },
});

const says = (text: string, output = 5): Turn[number] => ({
  content: [{ type: "text", text }],
  finishReason: { unified: "stop", raw: "stop" },
  usage: tokens(output),
  warnings: [],
});

const calls = (name: string, input: unknown, output = 5): Turn[number] => ({
  content: [{ type: "tool-call", toolCallId: `id-${name}`, toolName: name, input: JSON.stringify(input) }],
  finishReason: { unified: "tool-calls", raw: "tool_calls" },
  usage: tokens(output),
  warnings: [],
});

function scripted(turns: Turn, over: Partial<LlmVendor> = {}) {
  const languageModel = new MockLanguageModelV4({ doGenerate: turns });
  const vendor: LlmVendor = {
    name: "test", model: "test-model", real: true, languageModel,
    reasoning: () => undefined, answer: "tool", ...over,
  };
  return { vendor, sent: languageModel.doGenerateCalls };
}

const schema = z.object({ name: z.string() });
const caps = { output: 100, steps: 4, reasoning: "high" } as const;
const signal = new AbortController().signal;

const complete = (over: Partial<CompleteRequest<typeof schema>> = {}): CompleteRequest<typeof schema> => ({
  system: "sys", prompt: "build it", schema, caps, signal, ...over,
});

const chat = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  system: "sys", messages: [{ role: "user", content: "hi" }], tools: [], caps, signal,
  emit: () => {}, turn: 1, ...over,
});

const readFile: Tool = {
  name: "read_file",
  description: "Read a file.",
  inputSchema: z.object({ path: z.string() }),
  execute: (args) => `${(args as { path: string }).path}: a box`,
};

/** Tool rows, with the one field that is a measurement rather than a fact zeroed. */
const rows = (events: RunEvent[]) =>
  events.map((e) => (e.kind === "tool" && e.phase === "result" ? { ...e, ms: 0 } : e));

/** The words of the last message sent, which is the caller's prompt. */
const promptOf = (call: { prompt: unknown }): string =>
  ((call.prompt as { content?: { text?: string }[] }[]).at(-1)?.content ?? []).map((p) => p.text ?? "").join("");

test("a stage is one structured-output call, or text plus a schema footer for a text vendor", async () => {
  const plain = scripted([says(JSON.stringify({ name: "spotlight" }))], {
    reasoning: (effort) => ({ test: { effort } }),
    reasoningDefault: "none",
  });
  const structured = await createModel(plain.vendor).complete(complete());

  assert.deepEqual(structured.object, { name: "spotlight" });
  assert.equal(plain.sent.length, 1);
  assert.equal(plain.sent[0].maxOutputTokens, caps.output);
  assert.deepEqual(plain.sent[0].providerOptions, { test: { effort: "none" } }, "the vendor's default beats the stage's");
  // The subsets are reported beside the counts they are part of, and the model is the one the
  // response named.
  assert.deepEqual(structured.usage, {
    provider: "test", model: "mock-model-id", inputTokens: 10, outputTokens: 5,
    cachedInputTokens: 3, reasoningTokens: 2, latencyMs: structured.usage.latencyMs,
  });
  assert.ok(typeof structured.usage.latencyMs === "number" && structured.usage.latencyMs >= 0);

  const textual = scripted([says(JSON.stringify({ name: "spotlight" }))], { answer: "json", schemaFooter });
  const parsed = await createModel(textual.vendor).complete(complete());

  assert.deepEqual(parsed.object, { name: "spotlight" });
  assert.ok(
    promptOf(textual.sent[0]).endsWith(schemaFooter(schema)),
    "anything after it would be uncacheable bytes in front"
  );
});

test("an unusable answer is asked once more with the note, and both attempts are billed", async () => {
  const { vendor, sent } = scripted([says("I would rather chat"), says(JSON.stringify({ name: "spotlight" }))]);
  const { object, usage } = await createModel(vendor).complete(complete({ retryNote: "Answer in the schema." }));

  assert.deepEqual(object, { name: "spotlight" });
  assert.ok(promptOf(sent[1]).endsWith("Answer in the schema."));
  assert.equal(usage.outputTokens, 10, "the wasted first answer is not free");
});

test("a second unusable answer throws, carrying the raw text and both bills", async () => {
  const { vendor } = scripted([says("not json"), says("still not json")]);
  const error = await createModel(vendor).complete(complete()).catch((err: unknown) => err);

  assert.ok(error instanceof AnswerUnusableError);
  assert.equal(error.text, "still not json", "the raw answer is the only evidence of why");
  assert.equal(error.usage.outputTokens, 10);
});

test("a chat turn returns every step's messages, the final text and the tool rows", async () => {
  const { vendor } = scripted([calls("read_file", { path: "view.tsx" }), says("done")]);
  const events: RunEvent[] = [];
  const turn = await createModel(vendor).chat(chat({ tools: [readFile], emit: (e) => events.push(e) }));

  assert.equal(turn.text, "done");
  assert.equal(turn.steps, 2);
  assert.equal(turn.stopped, "model");
  assert.deepEqual(
    turn.messages.map((message) => message.role),
    ["assistant", "tool", "assistant"],
    "the tool call and its result are part of what the next turn sees"
  );
  assert.deepEqual(rows(events), [
    { kind: "tool", turn: 1, name: "read_file", phase: "call", args: { path: "view.tsx" } },
    { kind: "tool", turn: 1, name: "read_file", phase: "result", ok: true, result: "view.tsx: a box", ms: 0 },
  ]);
});

test("a tool that throws still leaves its row, and the turn goes on", async () => {
  const { vendor } = scripted([calls("read_file", { path: "view.tsx" }), says("done")]);
  const events: RunEvent[] = [];
  const broken: Tool = { ...readFile, execute: () => { throw new Error("no such file"); } };
  const turn = await createModel(vendor).chat(chat({ tools: [broken], emit: (e) => events.push(e) }));

  assert.equal(turn.text, "done", "a failed tool is the model's problem, not the turn's");
  assert.deepEqual(rows(events)[1], {
    kind: "tool", turn: 1, name: "read_file", phase: "result", ok: false, error: "no such file", ms: 0,
  });
});

test("a turn says which condition ended its loop", async () => {
  const stop = async (turns: Turn, over: Partial<ChatRequest>) =>
    (await createModel(scripted(turns).vendor).chat(chat(over))).stopped;
  const toolTurns: Turn = [calls("read_file", { path: "view.tsx" }), calls("read_file", { path: "view.tsx" })];

  assert.equal(await stop([calls("read_file", { path: "view.tsx" }), says("done")], { tools: [readFile] }), "model");
  assert.equal(await stop(toolTurns, { tools: [readFile], caps: { ...caps, steps: 2 } }), "steps");
  assert.equal(
    await stop(toolTurns, { tools: [readFile], caps: { ...caps, steps: 10, totalOutput: 8 } }),
    "budget"
  );
});

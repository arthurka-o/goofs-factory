import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { AnswerUnusableError } from "../src/model";
import { renderPrompt } from "../src/prompts";
import type { CompleteRequest, Model, RunEvent, Usage } from "../src/ports";
import { runStage, type StageSpec } from "../src/stage";

const schema = z.object({ name: z.string() });
const caps = { output: 100, reasoning: "none" } as const;
const usage = (outputTokens: number): Usage => ({ provider: "test", model: "scripted", inputTokens: 10, outputTokens });

/** A model that answers from a script — an `Error` in it is thrown — and keeps what it was asked. */
function scripted(answers: unknown[]) {
  const asked: CompleteRequest<z.ZodTypeAny>[] = [];
  const model: Model = {
    name: "test",
    model: "scripted",
    async complete(req) {
      asked.push(req);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return { object: answer as never, usage: usage(asked.length) };
    },
    chat: () => {
      throw new Error("a stage makes no chat call");
    },
  };
  return { model, asked };
}

/** The run's stream, one string per event: what happened, without the payloads. */
const trace = (events: RunEvent[]): string[] =>
  events.map((event) => (event.kind === "stage" ? `${event.stage}:${event.status}` : event.kind));

function run(model: Model, over: Partial<StageSpec<typeof schema>> = {}, signal = new AbortController().signal) {
  const events: RunEvent[] = [];
  const spec: StageSpec<typeof schema> = { name: "scenarios", system: "sys", prompt: "draft them", schema, caps, ...over };
  return { events, result: runStage({ model, emit: (event) => events.push(event), signal }, spec) };
}

test("a stage is one call: started, then ok with what the call cost", async () => {
  const { model, asked } = scripted([{ name: "spotlight" }]);
  const { events, result } = run(model, { after: () => "" });
  const { object, usage: billed, attempts } = await result;

  assert.deepEqual(object, { name: "spotlight" });
  assert.deepEqual([attempts, billed.outputTokens, asked.length], [1, 1, 1], "an empty correction is not an ask");
  assert.equal(asked[0].retryNote, renderPrompt("retry", {}), "the model's own retry carries the note");
  assert.deepEqual(trace(events), ["scenarios:started", "scenarios:ok"]);
});

test("a correction is asked once, appended to the prompt, and its answer is inspected too", async () => {
  let inspections = 0;
  const { model, asked } = scripted([{ name: "first" }, { name: "second" }]);
  const { events, result } = run(model, {
    after: (object) => {
      inspections += 1;
      return object.name === "first" ? "name it again" : "";
    },
  });
  const { object, usage: billed, attempts } = await result;

  assert.deepEqual(object, { name: "second" });
  assert.deepEqual([attempts, inspections, billed.outputTokens], [2, 2, 3], "the retry is judged like the first answer");
  assert.equal(asked[1].prompt, `${asked[0].prompt}\n\nname it again`);
  assert.deepEqual(trace(events), ["scenarios:started", "retry", "scenarios:ok"]);
});

test("an unusable answer is reported with its raw text, and then rethrown", async () => {
  const { model } = scripted([new AnswerUnusableError("off shape", usage(9), "I would rather chat")]);
  const { events, result } = run(model);
  const error = await result.catch((err: unknown) => err);

  assert.ok(error instanceof AnswerUnusableError);
  assert.deepEqual(trace(events), ["scenarios:started", "error"]);
  const row = events[1];
  assert.ok(row.kind === "error");
  assert.deepEqual([row.text, row.usage?.outputTokens], ["I would rather chat", 9]);
});

test("an abort is cancelled, and any other failure is failed", async () => {
  const controller = new AbortController();
  controller.abort();
  const cancelled = run(scripted([new Error("stopped")]).model, {}, controller.signal);
  const error = await cancelled.result.catch((err: unknown) => err);

  assert.equal((error as Error).message, "stopped", "the caller still sees why");
  assert.deepEqual(trace(cancelled.events), ["scenarios:started", "scenarios:cancelled"]);

  const failed = run(scripted([new Error("no credentials")]).model);
  await failed.result.catch(() => {});
  assert.deepEqual(trace(failed.events), ["scenarios:started", "scenarios:failed"]);
});

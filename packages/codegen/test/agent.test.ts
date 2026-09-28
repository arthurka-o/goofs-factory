import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { MockLanguageModelV4 } from "ai/test";
/** The exact result type the mock expects back, so the script literal is checked, not widened. */
type MockTurn = Awaited<ReturnType<InstanceType<typeof MockLanguageModelV4>["doGenerate"]>>;
import { runAgent, type RunAgentToolEvent } from "../src/agent";
import { codegenTools, type CodegenTool } from "../src/tools";
import { createFixtureProvider, type LlmProvider } from "@goofs/llm";

/**
 * The fixture provider does not stand up an SDK model. `runAgent` must surface that
 * clearly rather than silently returning junk.
 */
test("runAgent throws on a fixture provider with no agentModel", async () => {
  const provider = createFixtureProvider();
  await assert.rejects(
    () =>
      runAgent({
        provider,
        system: "you are a test",
        prompt: "describe something",
        tools: [],
        schema: z.object({ text: z.string() }),
      }),
    /no agentModel/
  );
});

test("codegenTools have the shape runAgent expects", () => {
  // The agent's SDK translation relies on `name`, `description`, `inputSchema`, and
  // `execute`. A tool without one of those would silently break the loop.
  for (const tool of codegenTools) {
    assert.equal(typeof tool.name, "string", `${tool.name}: name`);
    assert.equal(typeof tool.description, "string", `${tool.name}: description`);
    assert.ok(tool.inputSchema !== undefined, `${tool.name}: inputSchema`);
    assert.equal(typeof tool.execute, "function", `${tool.name}: execute`);
  }
});

/**
 * A provider whose `agentModel` is a scripted `MockLanguageModelV4`. Each entry in `steps`
 * is one model turn's tool call; the mock hands them out in order and counts the calls, so
 * a test can assert how many turns the loop spent.
 */
function scriptedProvider(steps: Array<{ toolName: string; input: unknown }>): {
  provider: LlmProvider;
  calls: () => number;
} {
  const model = new MockLanguageModelV4({
    doGenerate: async (): Promise<MockTurn> => {
      const turn = turns++;
      const step = steps[turn];
      if (step === undefined) {
        throw new Error(`scriptedProvider: the loop asked for turn ${turn}, past the script`);
      }
      return {
        content: [
          {
            type: "tool-call",
            toolCallId: `call-${turn}`,
            toolName: step.toolName,
            input: JSON.stringify(step.input),
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  let turns = 0;
  return {
    provider: {
      name: "scripted",
      real: true,
      model: "scripted-v1",
      agentModel: model,
      agentView: {
        vendorName: "scripted",
        modelId: "scripted-v1",
        schemaLeadsTheRequest: false,
        reasoningOptions: () => undefined,
      },
      async generateText() {
        throw new Error("not used — the agent loop calls agentModel directly");
      },
      async generateObject() {
        throw new Error("not used — the agent loop calls agentModel directly");
      },
    },
    calls: () => turns,
  };
}

/** A `lookup` tool that always answers, so the loop has something real to call. */
const stubLookup: CodegenTool = {
  name: "lookup",
  description: "read something by name",
  inputSchema: z.object({ name: z.string() }),
  execute: () => "fadeIn(durationMs: 200)",
};

/**
 * The one invariant `submit_answer` being terminal buys: the loop ends on the step that
 * answers, so a model that would happily submit again never gets the chance.
 *
 * The script has a third turn that submits a *different* answer. If the loop kept going it
 * would consume that turn, and — before the fix — `runAgent` would return the second answer
 * while the first was silently discarded. So this asserts both the turn count and the value:
 * a regression fails twice, from either direction.
 */
test("runAgent stops the loop on the step that calls submit_answer", async () => {
  const { provider, calls } = scriptedProvider([
    { toolName: "lookup", input: { name: "fadeIn" } },
    { toolName: "submit_answer", input: { text: "first answer" } },
    { toolName: "submit_answer", input: { text: "second answer" } },
  ]);

  const result = await runAgent({
    provider,
    system: "you are a test",
    prompt: "describe something",
    tools: [stubLookup],
    schema: z.object({ text: z.string() }),
  });

  assert.equal(result.object.text, "first answer");
  // Two turns: the lookup, then the answer. The third script entry is never reached, which
  // is why this does not throw "past the script".
  assert.equal(calls(), 2);
});

/**
 * A model that answers immediately should cost exactly one turn, not `maxSteps`. Before the
 * fix this was the expensive case: a short round still ran the whole step budget, so every
 * answer was paid for nine or eleven times.
 */
test("runAgent spends one turn on a model that answers without looking anything up", async () => {
  const { provider, calls } = scriptedProvider([
    { toolName: "submit_answer", input: { text: "answer" } },
  ]);

  await runAgent({
    provider,
    system: "you are a test",
    prompt: "describe something",
    tools: [stubLookup],
    schema: z.object({ text: z.string() }),
    maxSteps: 12,
  });

  assert.equal(calls(), 1);
});

/** The lifecycle log gets one `submit_answer` row pair per call, so one per round. */
test("runAgent logs exactly one submit_answer pair even when the model calls one tool first", async () => {
  const { provider } = scriptedProvider([
    { toolName: "lookup", input: { name: "fadeIn" } },
    { toolName: "submit_answer", input: { text: "answer" } },
    { toolName: "submit_answer", input: { text: "another" } },
  ]);

  const events: string[] = [];
  const onToolEvent: RunAgentToolEvent = (row) => events.push(`${row.kind}:${row.name}`);

  await runAgent({
    provider,
    system: "you are a test",
    prompt: "describe something",
    tools: [stubLookup],
    schema: z.object({ text: z.string() }),
    onToolEvent,
  });

  assert.deepEqual(events, [
    "tool-call:lookup",
    "tool-result:lookup",
    "tool-call:submit_answer",
    "tool-result:submit_answer",
  ]);
});

/** A model that never answers still hits the step budget, and still throws. */
test("runAgent throws when the model never submits an answer", async () => {
  const { provider, calls } = scriptedProvider(
    Array.from({ length: 3 }, () => ({ toolName: "lookup", input: { name: "fadeIn" } }))
  );

  await assert.rejects(
    () =>
      runAgent({
        provider,
        system: "you are a test",
        prompt: "describe something",
        tools: [stubLookup],
        schema: z.object({ text: z.string() }),
        maxSteps: 3,
      }),
    /did not submit an answer/
  );
  assert.equal(calls(), 3, "the step budget is still a backstop for a model that never answers");
});

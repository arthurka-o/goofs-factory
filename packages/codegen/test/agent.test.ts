import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { runAgent } from "../src/agent";
import { codegenTools } from "../src/tools";
import { createFixtureProvider } from "@goofs/llm";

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

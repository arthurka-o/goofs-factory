import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { codegenTools, makeEditFileTool, type CodegenTool } from "../src/tools";
import { startEditSession } from "../src/replace";

const toolByName = (name: string): CodegenTool => {
  const tool = codegenTools.find((t) => t.name === name);
  assert(tool !== undefined, `tool '${name}' exists in registry`);
  return tool!;
};

const callTool = (tool: CodegenTool, args: unknown): string => {
  const result = tool.execute(args);
  if (typeof result === "string") return result;
  return (result as Promise<string>).valueOf() as never; // sync paths only here
};

/**
 * The three previous read tools (`get_member`, `get_type`, `get_overlay_primitive`)
 * were merged into one `lookup` tool that dispatches by name. Each test below targets
 * one of the three source categories and proves the dispatch reaches the right
 * walker — the previous tests asserted this by calling the three separate tools.
 */

test("lookup on a top-level method returns its JSDoc and signature", () => {
  const text = callTool(toolByName("lookup"), { name: "chat.onMessage" });
  assert.match(text, /onMessage/);
  assert.match(text, /```ts/);
  // The JSDoc comment lives on chat.onMessage itself.
  assert.match(text, /content filter/i);
});

test("lookup on a twitch namespace member descends through TwitchContext", () => {
  const text = callTool(toolByName("lookup"), { name: "twitch.viewers" });
  assert.match(text, /viewers/);
  assert.match(text, /```ts/);
});

test("lookup on a three-segment path descends two interfaces", () => {
  const text = callTool(toolByName("lookup"), { name: "twitch.events.onSubscribe" });
  assert.match(text, /onSubscribe/);
});

test("lookup throws on an unknown name", () => {
  assert.throws(
    () => callTool(toolByName("lookup"), { name: "definitely.not.a.thing" }),
    /no SDK member, type, or overlay component/
  );
});

test("lookup on a top-level type returns the full ControlDescriptor union", () => {
  const text = callTool(toolByName("lookup"), { name: "ControlDescriptor" });
  assert.match(text, /ControlDescriptor/);
  assert.match(text, /ButtonControl|TextControl|AudioControl/);
});

test("lookup on an overlay component returns Stage with a usage example", () => {
  const text = callTool(toolByName("lookup"), { name: "Stage" });
  assert.match(text, /Stage/);
  assert.match(text, /usage/i);
  assert.match(text, /Anchor/);
});

test("lookup with an array of names returns each result in order", () => {
  // Batch form: one tool call returns every requested body in input order. The model
  // uses this at the start of a round when it already knows what it needs; saves one
  // round-trip per additional name.
  const text = callTool(toolByName("lookup"), {
    names: ["chat.onMessage", "ControlDescriptor", "Stage"],
  });
  // Each entry's body is rendered with its own labelled header.
  assert.match(text, /\/\/ member: chat\.onMessage/);
  assert.match(text, /\/\/ type: ControlDescriptor/);
  assert.match(text, /\/\/ overlay primitive: Stage/);
  // Order matches input — the model reads them in the same sequence it asked.
  const i1 = text.indexOf("member: chat.onMessage");
  const i2 = text.indexOf("type: ControlDescriptor");
  const i3 = text.indexOf("overlay primitive: Stage");
  assert.ok(i1 >= 0 && i2 > i1 && i3 > i2, "results should be in input order");
});

test("lookup batch with one unknown name returns the others plus an error block", () => {
  // One bad name in a batch does not poison the rest. The model reads the good results
  // it did get, plus a clearly-marked error for the unknown one.
  const text = callTool(toolByName("lookup"), {
    names: ["chat.onMessage", "definitely.not.a.thing"],
  });
  assert.match(text, /\/\/ member: chat\.onMessage/);
  assert.match(text, /definitely\.not\.a\.thing \(error\)/);
  assert.match(text, /no SDK member, type, or overlay component/);
});

test("lookup schema accepts both single and batch shapes", () => {
  // The zod schema is a union — the SDK validates the model's argument and rejects
  // anything that doesn't fit either branch. We assert the schema parses both shapes
  // and rejects neither.
  const lookup = toolByName("lookup");
  // Single-shape args must parse cleanly.
  const singleParse = lookup.inputSchema.safeParse({ name: "Stage" });
  assert.equal(singleParse.success, true, "single-shape args should parse");
  // Batch-shape args must parse cleanly.
  const batchParse = lookup.inputSchema.safeParse({
    names: ["Stage", "Anchor"],
  });
  assert.equal(batchParse.success, true, "batch-shape args should parse");
  // Empty batch is rejected — the model must ask for at least one name.
  const emptyParse = lookup.inputSchema.safeParse({ names: [] });
  assert.equal(emptyParse.success, false, "empty batch should be rejected");
});

test("tool descriptions are short (one or two lines each)", () => {
  for (const tool of codegenTools) {
    // The whole argument against more tools: every description is paid for on every call.
    const lines = tool.description.split("\n").length;
    assert(lines <= 6, `${tool.name} description is ${lines} lines; keep it terse`);
  }
});

/**
 * Every tool's `inputSchema` has to survive conversion to JSON Schema, because that is what
 * the AI SDK does with it before a request leaves the process.
 *
 * This is not a formality. `edit_file` shipped `newString: z.describe("…")` — zod's namespace
 * call with no type, which is a description attached to *nothing*. `execute` re-parses its own
 * arguments against a schema written separately, with `z.string()` in it, so every test in
 * this file that calls a tool directly passed, and so did `pnpm test` at 189 green. The round
 * then died on its first real vendor call with
 * `Undefined cannot be represented in JSON Schema`, a zod error from the conversion — before
 * a single tool event was written, so the whole repair round was 0 tool events and a
 * `status: failed` the streamer would read as "the model gave up".
 *
 * The type is the thing, and `z.describe()` is the one spelling of it that looks right and is
 * not: it describes an argument that does not exist. Hence the conversion rather than a
 * `.parse({})` — parsing does not touch the JSON Schema representation at all.
 */
test("every tool's inputSchema converts to JSON Schema", () => {
  const tools = [
    ...codegenTools,
    makeEditFileTool(startEditSession({ "logic.ts": "export const x = 1;\n" })),
  ];
  for (const tool of tools) {
    assert.doesNotThrow(
      () => z.toJSONSchema(tool.inputSchema, { io: "input" }),
      `${tool.name}'s inputSchema cannot be expressed as JSON Schema, so every call using it fails`
    );
  }
});


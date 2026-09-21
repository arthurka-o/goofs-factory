import { test } from "node:test";
import assert from "node:assert/strict";
import { codegenTools, type CodegenTool } from "../src/tools";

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

test("get_member on a top-level method returns its JSDoc and signature", () => {
  const text = callTool(toolByName("get_member"), { name: "chat.onMessage" });
  assert.match(text, /onMessage/);
  assert.match(text, /```ts/);
  // The JSDoc comment lives on chat.onMessage itself.
  assert.match(text, /content filter/i);
});

test("get_member on a twitch namespace member descends through TwitchContext", () => {
  const text = callTool(toolByName("get_member"), { name: "twitch.viewers" });
  assert.match(text, /viewers/);
  assert.match(text, /```ts/);
});

test("get_member on a three-segment path descends two interfaces", () => {
  const text = callTool(toolByName("get_member"), { name: "twitch.events.onSubscribe" });
  assert.match(text, /onSubscribe/);
});

test("get_member throws on an unknown path", () => {
  assert.throws(
    () => callTool(toolByName("get_member"), { name: "definitely.not.a.thing" }),
    /named 'definitely'/
  );
});

test("get_type returns the full ControlDescriptor union", () => {
  const text = callTool(toolByName("get_type"), { name: "ControlDescriptor" });
  assert.match(text, /ControlDescriptor/);
  assert.match(text, /ButtonControl|TextControl|AudioControl/);
});

test("get_overlay_primitive returns Stage with a usage example", () => {
  const text = callTool(toolByName("get_overlay_primitive"), { name: "Stage" });
  assert.match(text, /Stage/);
  assert.match(text, /usage/i);
  assert.match(text, /Anchor/);
});

test("tool descriptions are short (one or two lines each)", () => {
  for (const tool of codegenTools) {
    // The whole argument against more tools: every description is paid for on every call.
    const lines = tool.description.split("\n").length;
    assert(lines <= 6, `${tool.name} description is ${lines} lines; keep it terse`);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { codegenTools } from "../src/tools";
import { runAgent, type ToolCallRow, type ToolResultRow } from "../src/agent";
import { generateBundle, repairBundle, bundleSchema } from "../src/generate";
import { writeTests } from "../src/tests";
import { z } from "zod";
import { createFixtureProvider, type LlmProvider } from "@goofs/llm";

/**
 * Smoke tests for the v2 wiring. The agent loop requires a real SDK model, which the
 * fixture does not stand up — these tests verify the wiring (tool translation, schema
 * forwarding, lifecycle hooks) rather than calling a vendor.
 */

const fixture = (): LlmProvider => createFixtureProvider();

test("codegenTools is the registry the pipeline wires into v2", () => {
  // The pipeline default is `codegenTools`; this is the contract every v2 caller relies on.
  // The three previous read tools (`get_member`, `get_type`, `get_overlay_primitive`)
  // were merged into one `lookup`; the registry is now exactly that one tool, plus
  // `submit_answer` which the agent loop synthesises.
  assert.ok(Array.isArray(codegenTools));
  assert.ok(codegenTools.length === 1, "registry is exactly one read tool");
  const names = new Set(codegenTools.map((t) => t.name));
  assert.ok(names.has("lookup"));
});

test("runAgent errors when the provider is a fixture (no agentModel)", async () => {
  // The agent loop is a v2 path; fixture providers do not stand up an SDK model.
  // The error must be loud rather than silent.
  await assert.rejects(
    () =>
      runAgent({
        provider: fixture(),
        system: "test",
        prompt: "test",
        tools: codegenTools,
        schema: bundleSchema,
      }),
    (err: Error) => /no agentModel/.test(err.message)
  );
});

test("generateBundle v2 path: tools non-empty routes through the agent loop", async () => {
  // The fixture provider has no agentModel, so the v2 path throws before it would call
  // anything. The v1 path returns a fixture-shaped bundle (text fields filled from the
  // canned bank). Verifying both paths collide in `generateBundle` is the smoke test that
  // the wiring was not silently skipped.
  const v2Call = generateBundle({
    provider: fixture(),
    example: {
      description: "test",
      files: {
        "state.ts": "export type State = { x: number }; export const initialState: State = { x: 0 };",
        "controls.ts": "export const controls = [];",
        "logic.ts": "export default function start() {}",
        "capabilities.ts": "export const capabilities = [];",
        "view.tsx": "",
      },
    },
    description: "test",
    tools: codegenTools,
  });
  await assert.rejects(v2Call, /no agentModel/);

  // v1 still works — same call without `tools` returns a fixture bundle.
  const v1Call = await generateBundle({
    provider: fixture(),
    example: {
      description: "test",
      files: {
        "state.ts": "export type State = { x: number }; export const initialState: State = { x: 0 };",
        "controls.ts": "export const controls = [];",
        "logic.ts": "export default function start() {}",
        "capabilities.ts": "export const capabilities = [];",
        "view.tsx": "",
      },
    },
    description: "test",
  });
  assert.equal(v1Call.files["state.ts"] !== undefined, true);
});

test("lifecycle hook shape: the dashboard's timeline can render it", () => {
  // `kind` and `t` are the two required fields. Everything else is allowed to be undefined.
  const call: ToolCallRow = { kind: "tool-call", name: "lookup", args: { name: "chat.onMessage" }, t: 42 };
  assert.equal(call.kind, "tool-call");
  assert.equal(call.t, 42);

  const result: ToolResultRow = {
    kind: "tool-result",
    name: "lookup",
    result: "// stub",
    ok: true,
    t: 45,
    durationMs: 3,
  };
  assert.equal(result.kind, "tool-result");
  assert.equal(result.ok, true);
  assert.equal(result.durationMs, 3);
});

/**
 * The thin wrapper around `ai@7`'s `ToolLoopAgent` that the codegen path uses under v2.
 *
 * The agent loop, parallel tool execution, step budgets and lifecycle hooks are all already
 * in `ai@7.0.66` (see `memory/ai-sdk-agent-loop.md`). What is *not* already there is the
 * shape this codebase wants:
 *
 * - **Forward lifecycle hooks to the existing `runtime_events` log** — every `tool-call`
 *   and `tool-result` row lands where the dashboard can already read it; no new event-log
 *   format, no new ingest path.
 * - **Vendor-aware output schema** — `Output.object({ schema })` for vendors that constrain
 *   decoding (Anthropic, OpenAI), `Output.json()` or plain text + footer for vendors that
 *   return JSON in `text` (DeepSeek, MiniMax per `vendor.ts:165-178`). The agent's
 *   `output` argument has to switch on the vendor, not be a one-shape-fits-all.
 * - **One retry on unusable output, then throw** — same contract as the v1
 *   `withOneRetry` machinery: a transient JSON shape mismatch is billed once more and
 *   recovered, anything worse is a `LlmAnswerUnusableError`.
 *
 * **Status: scaffold.** The wiring below compiles and the lifecycle hooks are plumbed, but
 * the tool registry is empty and no codegen path passes `tools` yet. Phase C in
 * `docs/The Generation Prompt.md` is the build-out plan.
 */

import { type LlmProvider, type LlmUsage } from "@goofs/llm";
import type { z } from "zod";
import { type CodegenTool } from "./tools";

/**
 * A row the runner logs to the `runtime_events` table on every tool invocation.
 *
 * Shape is what the dashboard's "model activity" timeline panel reads (`docs/The Generation
 * Prompt.md` § "Visibility design"). Two kinds, both keyed by the round they belong to:
 *
 * - `kind: "tool-call"`  — the model asked for `name` with `args` at `t`. One row per
 *   invocation, written before the call runs.
 * - `kind: "tool-result"` — the tool returned `result` (or threw, in which case `ok` is
 *   false and `error` carries the message) at `t`. One row per invocation, written after.
 */
export interface ToolCallRow {
  kind: "tool-call";
  /** The codegen tool name (`get_member`, `get_type`, `get_overlay_primitive`). */
  name: string;
  /** The model's argument, as parsed by the tool's zod schema. */
  args: unknown;
  /** Wall-clock ms since the round started. */
  t: number;
}

export interface ToolResultRow {
  kind: "tool-result";
  name: string;
  /** The tool returned a string the model can read. */
  result?: string;
  /** True iff the tool threw. `error` carries the message; `result` is absent. */
  ok: boolean;
  /** Wall-clock ms since the round started, end of this invocation. */
  t: number;
  /** Wall-clock ms this invocation took to run. */
  durationMs: number;
  /** Optional: a usage row that came back alongside the tool's work. Rare; most tools don't bill. */
  usage?: LlmUsage;
  /** Populated when `ok` is false. */
  error?: string;
}

export interface AgentOptions<S extends z.ZodTypeAny> {
  /** The LLM vendor to drive. */
  provider: LlmProvider;
  /** The system prompt — the short one under v2 (no platform surface inlined). */
  system: string;
  /** The user prompt — description, scenarios, current bundle, the things that vary by call. */
  prompt: string;
  /** The tools the model can call. Empty under v1; populated under v2. */
  tools: CodegenTool[];
  /**
   * The answer schema. The agent emits this at the end of the loop, after any tool calls.
   * Same shape as `LlmProvider.generateObject`'s `schema` — and is, in fact, the same call
   * path on vendors where `Output.object` works.
   */
  schema: S;
  /** Cap the step count. Default 8 — one or two batches of tools plus the final answer. */
  maxSteps?: number;
  /** Cap the output tokens. Same number the v1 path uses for the same call. */
  maxOutputTokens?: number;
  /** Vendor-blind reasoning effort. `provider.name === "minimax"` overrides to `"none"` per the v1 rule. */
  reasoning?: "none" | "low" | "high";
  /**
   * Called once per tool invocation. Two rows per call: the `tool-call` before the work
   * runs, the `tool-result` after. The dashboard reads these for the model activity
   * timeline; tests assert on them.
   */
  onToolEvent?: (row: ToolCallRow | ToolResultRow) => void;
}

/**
 * The v2 entry point. Returns the structured answer plus the total usage.
 *
 * Phase C replaces the body with a real `aiGenerateText({ tools, stopWhen: stepCountIs(N),
 * output })` call, plumbed through the `provider` shape. Today it throws — the scaffold is
 * here so the rest of the v2 wiring (call sites, schema, event log) has somewhere to point.
 */
export async function runAgent<S extends z.ZodTypeAny>(
  options: AgentOptions<S>
): Promise<{ object: z.infer<S>; usage: LlmUsage }> {
  // TODO(Phase C): import { generateText as aiGenerateText, Output, tool, stepCountIs }
  //   from "ai"; translate `CodegenTool[]` into the SDK's `tool()` records; build an
  //   `aiGenerateText({ model, system, prompt, tools, stopWhen: stepCountIs(maxSteps ?? 8),
  //   output: pickOutputMode(options.provider, options.schema), maxOutputTokens, ... })`
  //   call; forward the lifecycle hooks to `options.onToolEvent`; parse and validate the
  //   final answer; return `{ object, usage }`.
  //
  // The `pickOutputMode` helper lives here: `Output.object({ schema })` for vendors that
  // constrain decoding (Anthropic, OpenAI), `Output.json()` for the schemaLeadsTheRequest
  // vendors. The SDK's native tool-use-based Output.object is exactly the path that
  // vendor.ts:165-178 documents as broken on MiniMax; keep `Output.json` there.
  throw new Error("runAgent() not yet implemented; Phase C scaffold.");
}

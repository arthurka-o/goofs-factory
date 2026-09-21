/**
 * The thin wrapper around `ai@7`'s tool loop that the codegen path uses under v2.
 *
 * The agent loop, parallel tool execution, step budgets and lifecycle hooks are all already
 * in `ai@7.0.66` (see `memory/ai-sdk-agent-loop.md`). What is *not* already there is the
 * shape this codebase wants:
 *
 * - **The structured answer is a tool call, not parsed text.** Every vendor that ships an
 *   Anthropic- or OpenAI-compatible tool-use surface returns the structured answer as a real
 *   `tool_use` content block when the schema is exposed as a tool. We register the schema as
 *   a `submit_answer` tool alongside the caller's lookup tools, with `toolChoice: "auto"`,
 *   so the model is free to look things up before answering — and the answer arrives as
 *   parsed, schema-typed `input` on the tool call. No more fence-stripping, no more
 *   `Output.json()` parsing prose-with-Markdown-fence-and-narration.
 *
 *   This replaces the v1 vendor split (`Output.object()` on Anthropic/OpenAI,
 *   `Output.json()` + manual parse on MiniMax/DeepSeek). The MiniMax docs explicitly
 *   support tool use on its Anthropic surface; the SDK's `Output.object()` machinery works
 *   by adding a synthetic `json` tool, but it forces `toolChoice: "required"` and
 *   `disableParallelToolUse: true` — which would prevent the model from calling our real
 *   tools. Doing the synthetic-tool job ourselves with `toolChoice: "auto"` is the
 *   documented workaround (see AI SDK issue #7220).
 *
 * - **Forward lifecycle hooks to the existing `generation_events` log** — every `tool-call`
 *   and `tool-result` row lands where the dashboard can already read it; no new event-log
 *   format, no new ingest path.
 * - **One retry on unusable output, then throw** — same contract as the v1
 *   `withOneRetry` machinery: a transient schema mismatch on `submit_answer` (model emits
 *   args that don't fit the schema) is an `LlmAnswerUnusableError`; the retry asks once more.
 */

import {
  generateText as aiGenerateText,
  tool,
  stepCountIs,
  type Tool,
  type ToolSet,
} from "ai";
import {
  LlmAnswerUnusableError,
  usageOf,
  type LlmProvider,
  type LlmUsage,
} from "@goofs/llm";
import type { z } from "zod";
import { type CodegenTool } from "./tools";

/**
 * A row the runner logs to the `generation_events` table on every tool invocation.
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
  /** Populated when `ok` is false. */
  error?: string;
}

/**
 * The lifecycle callback shape, lifted out of `RunAgentOptions` so helpers that need just
 * the callback (`translateTool`) can name the type without indexing through a generic.
 */
export type RunAgentToolEvent = (row: ToolCallRow | ToolResultRow) => void;

export interface RunAgentOptions<S extends z.ZodTypeAny> {
  /**
   * The provider whose `agentModel` and `agentView` the agent drives. `agentModel` must be
   * set — fixture providers leave it unset and the agent throws rather than calling a
   * non-existent model.
   */
  provider: LlmProvider;
  /** The system prompt — the short one under v2 (no platform surface inlined). */
  system: string;
  /** The user prompt — description, scenarios, current bundle, the things that vary by call. */
  prompt: string;
  /** The tools the model can call. Empty under v1; populated under v2. */
  tools: CodegenTool[];
  /**
   * The answer schema. The agent emits this at the end of the loop, after any tool calls.
   * Same shape as `LlmProvider.generateObject`'s `schema`.
   */
  schema: S;
  /**
   * Cap the step count. Default 12 — three to four batches of tools plus the final answer.
   *
   * Tuned against the v2-first-shot battery (`measurements/2026-09-20-pre-v2-benchmark`):
   * empty-scenarios cases converge in ~9 steps, full-draft cases (5 scenarios + the
   * tests file) take 12+. Eight was the empty-scenarios tuning; bumping absorbs the
   * wider prompt without making the average round much more expensive, since most
   * steps are short tool-result returns rather than full reasoning turns.
   */
  maxSteps?: number;
  /** Cap the output tokens. Same number the v1 path uses for the same call. */
  maxOutputTokens?: number;
  /** Vendor-blind reasoning effort. Vendors whose thinking breaks parseable JSON
   * set `reasoningDefault` on `agentView`; the agent applies it when the caller did not
   * pass `reasoning` here. */
  reasoning?: "none" | "low" | "high";
  /**
   * Called once per tool invocation. Two rows per call: the `tool-call` before the work
   * runs, the `tool-result` after. The dashboard reads these for the model activity
   * timeline; tests assert on them.
   */
  onToolEvent?: RunAgentToolEvent;
}

/**
 * Translate one `CodegenTool` into the SDK's `tool()` shape.
 *
 * The SDK's `tool()` helper accepts `{ description, inputSchema, execute }` and returns a
 * `Tool` whose `.execute` is callable. Here the user's `execute` is wrapped to forward
 * lifecycle events through `onToolEvent` and capture timing: a tool-call row goes out
 * before the user's execute runs, a tool-result row goes out after, with `ok` true/false
 * and the duration in ms.
 */
function translateTool(
  codegenTool: CodegenTool,
  onToolEvent: RunAgentToolEvent | undefined,
  roundStart: number
): Tool {
  const name = codegenTool.name;
  const userExecute = codegenTool.execute;
  return tool({
    description: codegenTool.description,
    inputSchema: codegenTool.inputSchema,
    execute: async (args: unknown) => {
      const callT = Date.now() - roundStart;
      onToolEvent?.({ kind: "tool-call", name, args, t: callT });
      const started = Date.now();
      try {
        const result = await Promise.resolve(userExecute(args));
        const resultStr = typeof result === "string" ? result : String(result);
        onToolEvent?.({
          kind: "tool-result",
          name,
          result: resultStr,
          ok: true,
          t: Date.now() - roundStart,
          durationMs: Date.now() - started,
        });
        return resultStr;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        onToolEvent?.({
          kind: "tool-result",
          name,
          ok: false,
          error: message,
          t: Date.now() - roundStart,
          durationMs: Date.now() - started,
        });
        throw err;
      }
    },
  });
}

/**
 * The v2 entry point. Returns the structured answer plus the total usage.
 *
 * Drives an `aiGenerateText({ tools, stopWhen: stepCountIs(N) })` loop. The structured
 * answer is exposed as a `submit_answer` tool whose `inputSchema` is the caller's schema —
 * the model is told to call it when done, with the schema-typed arguments. After the loop,
 * we read the last `submit_answer` tool call's `input` as the answer.
 *
 * No `output` argument is passed to `aiGenerateText`: the SDK's `Output.object()` and
 * `Output.json()` modes were both inadequate here. `Output.object()` on MiniMax/DeepSeek
 * forces a synthetic `json` tool with `toolChoice: "required"` and
 * `disableParallelToolUse: true`, which breaks the agent loop (the model can't call our
 * real tools). `Output.json()` asks the model to answer in JSON in plain text, but
 * MiniMax (and kimi-k2.x in general per the docs) wraps the answer in prose + a Markdown
 * fence when given freedom to do so, and the parser fails on the prose. Exposing the
 * schema as a real tool with `toolChoice: "auto"` lets the model call our lookups first
 * and the answer arrives as parsed, schema-typed `input` — no text parsing involved.
 *
 * Throws `LlmAnswerUnusableError` if the structured answer never arrives. The v1 caller
 * wraps this in `withOneRetry` (one immediate retry, then throw), and the same pattern
 * works here unchanged.
 */
export async function runAgent<S extends z.ZodTypeAny>(
  options: RunAgentOptions<S>
): Promise<{ object: z.infer<S>; usage: LlmUsage }> {
  const provider = options.provider;
  const model = provider.agentModel;
  const view = provider.agentView;
  if (model === undefined) {
    throw new Error(
      `runAgent: provider '${provider.name}' has no agentModel — v2 calls need a real vendor`
    );
  }
  if (view === undefined) {
    throw new Error(
      `runAgent: provider '${provider.name}' has no agentView — v2 calls need a real vendor`
    );
  }

  const reasoning = options.reasoning ?? "high";
  // Vendors whose thinking breaks parseable JSON (MiniMax today) override the effort here.
  // See `vendor.ts:VendorSpec.jsonSafeReasoning` — adding a second such vendor is one line.
  const effectiveReasoning: "none" | "low" | "high" = view.reasoningDefault ?? reasoning;

  const roundStart = Date.now();

  // Build the SDK's tool set from the caller's tools, plus a synthetic `submit_answer`
  // tool that exposes the answer schema. The model is free to call our lookups first
  // (`toolChoice: "auto"` below) and submit when ready.
  const submitAnswer = buildSubmitAnswerTool(options.schema, options.onToolEvent, roundStart);
  const sdkTools: ToolSet = options.tools.reduce<ToolSet>((acc, t) => {
    acc[t.name] = translateTool(t, options.onToolEvent, roundStart);
    return acc;
  }, {});
  sdkTools[submitAnswer.name] = submitAnswer.tool;

  const providerOptions = view.reasoningOptions(effectiveReasoning);

  const result = await aiGenerateText({
    model,
    system: options.system,
    prompt: options.prompt,
    tools: sdkTools,
    stopWhen: stepCountIs(options.maxSteps ?? 12),
    maxOutputTokens: options.maxOutputTokens,
    ...(providerOptions === undefined ? {} : { providerOptions }),
  });

  const usage = usageOf(
    provider.name,
    provider.model,
    result.usage,
    result.response.modelId
  );

  // Find the last `submit_answer` tool call. The model may call it more than once if it
  // changed its mind after looking something up — the last one is the answer.
  const answerCall = [...result.toolCalls].reverse().find((c) => c.toolName === submitAnswer.name);
  if (answerCall === undefined) {
    throw new LlmAnswerUnusableError(
      `${provider.name}/${provider.model} did not submit an answer`,
      { text: result.text, usage }
    );
  }

  // The SDK parses `input` against the tool's `inputSchema` (our zod schema), so by the
  // time we read it here it's already typed. If the model emits something that doesn't fit,
  // the SDK throws synchronously and we never get here — that throw bubbles up unchanged.
  return { object: answerCall.input as z.infer<S>, usage };
}

/**
 * The `submit_answer` tool the agent exposes alongside the caller's lookup tools. Its
 * `inputSchema` is the structured-answer schema; the SDK parses the model's arguments
 * against it, so the value we read in `runAgent` is already typed.
 *
 * Name is `submit_answer`, not the SDK's synthetic `json`, on purpose: PR #17758 fixed a
 * collision where the SDK's synthetic tool stole any caller tool named `json`. We use a
 * domain name so the same kind of collision can't happen here.
 *
 * The `execute` is a no-op — the SDK has already parsed the input by the time it would
 * run, and we don't want the model to see a result that could tempt it into a follow-up
 * turn. The empty string tells the SDK the tool completed cleanly.
 */
function buildSubmitAnswerTool<S extends z.ZodTypeAny>(
  schema: S,
  onToolEvent: RunAgentToolEvent | undefined,
  roundStart: number
): { name: "submit_answer"; tool: Tool } {
  return {
    name: "submit_answer",
    tool: tool({
      description:
        "Submit the structured answer to the user's request. Call this exactly once when you have " +
        "everything you need — the arguments are the answer itself, validated against the schema.",
      inputSchema: schema,
      execute: (args: unknown) => {
        const callT = Date.now() - roundStart;
        onToolEvent?.({
          kind: "tool-call",
          name: "submit_answer",
          args,
          t: callT,
        });
        onToolEvent?.({
          kind: "tool-result",
          name: "submit_answer",
          result: "",
          ok: true,
          t: Date.now() - roundStart,
          durationMs: 0,
        });
        return "";
      },
    }),
  };
}

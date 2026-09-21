/**
 * The thin wrapper around `ai@7`'s tool loop that the codegen path uses under v2.
 *
 * The agent loop, parallel tool execution, step budgets and lifecycle hooks are all already
 * in `ai@7.0.66` (see `memory/ai-sdk-agent-loop.md`). What is *not* already there is the
 * shape this codebase wants:
 *
 * - **Forward lifecycle hooks to the existing `generation_events` log** — every `tool-call`
 *   and `tool-result` row lands where the dashboard can already read it; no new event-log
 *   format, no new ingest path.
 * - **Vendor-aware output schema** — `Output.object({ schema })` for vendors that constrain
 *   decoding (Anthropic, OpenAI), `Output.json()` for vendors that return JSON in `text`
 *   (DeepSeek, MiniMax per `vendor.ts:165-178`). The agent's `output` argument has to
 *   switch on the vendor, not be a one-shape-fits-all.
 * - **One retry on unusable output, then throw** — same contract as the v1
 *   `withOneRetry` machinery: a transient JSON shape mismatch is billed once more and
 *   recovered, anything worse is a `LlmAnswerUnusableError`.
 *
 * Reads the SDK model and vendor flags off `LlmProvider.agentModel` /
 * `LlmProvider.agentView` so the SDK call is a one-liner against an interface `@goofs/llm`
 * itself owns. That keeps the layering clean: `@goofs/llm` knows about vendors, `@goofs/codegen`
 * knows about goofs, neither has to import the other for the agent path.
 */

import {
  generateText as aiGenerateText,
  NoObjectGeneratedError,
  Output,
  tool,
  stepCountIs,
  type Tool,
  type ToolSet,
} from "ai";
import {
  LlmAnswerUnusableError,
  schemaFooter,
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
  /** Cap the step count. Default 8 — one or two batches of tools plus the final answer. */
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
 * Drives an `aiGenerateText({ tools, stopWhen: stepCountIs(N), output })` loop. The output
 * mode switches on `provider.agentView.schemaLeadsTheRequest`: Anthropic and OpenAI use
 * `Output.object({ schema })` to constrain decoding; DeepSeek and MiniMax use `Output.json()`
 * because their SDKs return JSON as plain `text` rather than through `tool_use`, so the
 * schema lands at the tail of the prompt and we validate here.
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
  // Some vendors (MiniMax today) burn the output budget on thinking and break parseable
  // JSON. The override is set on the vendor's spec (`jsonSafeReasoning`) and surfaces as
  // `view.reasoningDefault` — see `vendor.ts:VendorSpec.jsonSafeReasoning`. Adding a
  // second such vendor is a one-line change there, not a new branch in every caller.
  const effectiveReasoning: "none" | "low" | "high" = view.reasoningDefault ?? reasoning;

  const roundStart = Date.now();

  const sdkTools: ToolSet = options.tools.reduce<ToolSet>((acc, t) => {
    acc[t.name] = translateTool(t, options.onToolEvent, roundStart);
    return acc;
  }, {});

  const output = view.schemaLeadsTheRequest
    ? Output.json()
    : Output.object({ schema: options.schema });

  const providerOptions = view.reasoningOptions(effectiveReasoning);

  let prompt = options.prompt;
  if (view.schemaLeadsTheRequest) {
    // Mirror `vendor.ts:generateObjectAsText`: the schema goes at the tail so the leading
    // bytes (which the vendor's prefix cache keys on) stay byte-identical with v1 calls.
    prompt = prompt + schemaFooter(options.schema);
  }

  let result: Awaited<ReturnType<typeof aiGenerateText>>;
  try {
    result = await aiGenerateText({
      model,
      system: options.system,
      prompt,
      tools: sdkTools,
      stopWhen: stepCountIs(options.maxSteps ?? 8),
      output,
      maxOutputTokens: options.maxOutputTokens,
      ...(providerOptions === undefined ? {} : { providerOptions }),
    });
  } catch (err) {
    if (err instanceof LlmAnswerUnusableError) throw err;
    if (NoObjectGeneratedError.isInstance(err)) {
      throw new LlmAnswerUnusableError(
        `${provider.name}/${provider.model} did not produce a structured answer`,
        {
          cause: err,
          text: err.text,
          usage: usageOf(provider.name, provider.model, err.usage, err.response?.modelId),
        }
      );
    }
    throw err;
  }

  const usage = usageOf(
    provider.name,
    provider.model,
    result.usage,
    result.response.modelId
  );

  if (view.schemaLeadsTheRequest) {
    // `Output.json()` lands the JSON in `result.text`. Parse + validate here, same shape
    // `vendor.ts:generateObjectAsText` uses, and throw `LlmAnswerUnusableError` on a
    // schema mismatch so the caller's retry sees the same failure mode as a v1 call.
    const text = result.text;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch (err) {
      throw new LlmAnswerUnusableError(
        `${provider.name}/${provider.model} answered outside the requested schema`,
        { cause: err, text, usage }
      );
    }
    const parsed = options.schema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new LlmAnswerUnusableError(
        `${provider.name}/${provider.model} answered outside the requested schema`,
        { cause: parsed.error, text, usage }
      );
    }
    return { object: parsed.data, usage };
  }

  // `Output.object()` populates `result.output`. A missing output here means the SDK did
  // not surface a structured answer at all (e.g. tool calls but no final message) — same
  // failure shape as a malformed JSON answer.
  if (result.output === undefined) {
    throw new LlmAnswerUnusableError(
      `${provider.name}/${provider.model} answered without an object`,
      { text: result.text, usage }
    );
  }
  return { object: result.output as z.infer<S>, usage };
}

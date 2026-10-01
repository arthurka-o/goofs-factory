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
 *   `submit_answer` is also a **stop condition** (`stopWhen: [hasToolCall("submit_answer"),
 *   stepCountIs(N)]`). Making it terminal is what stops a round paying for several copies
 *   of the same bundle: without it the loop ran to the step budget, took the last answer,
 *   and threw the rest away.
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
  hasToolCall,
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
  /** The codegen tool name (`lookup`, plus `submit_answer` for the terminal answer). */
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
  /**
   * `true` on rows 2..N of a batch tool call. The first row carries the full result;
   * the siblings carry empty results and `batchOf: <first-row-id>` so the dashboard
   * can collapse them into a single visual entry. Absent on single-call tools and on
   * the first row of a batch (the "primary" row).
   */
  batchSibling?: boolean;
  /**
   * The first row's identifying name — the model's first arg in the batch — that sibling
   * rows group under. Combined with the position in the events stream, this is enough to
   * reconstruct "these N rows came from one tool call."
   */
  batchOf?: string;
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
   * Backstop cap on the step count. Default 12 — three to four batches of tools plus the
   * final answer.
   *
   * Not the normal exit: `stopWhen` also stops on the step that calls `submit_answer`, so a
   * well-behaved round leaves steps on the table. This only bites a model that never
   * answers, which throws `LlmAnswerUnusableError` rather than returning.
   *
   * Tuned against the v2-first-shot battery (`measurements/2026-09-20-pre-v2-benchmark`):
   * empty-scenarios cases converge in ~9 steps, full-draft cases (5 scenarios + the
   * tests file) take 12+. Eight was the empty-scenarios tuning; bumping absorbs the
   * wider prompt without making the average round much more expensive, since most
   * steps are short tool-result returns rather than full reasoning turns.
   */
  maxSteps?: number;
  /**
   * Ceiling on output tokens for the **whole round**, across every step, as opposed to
   * `maxOutputTokens`, which the SDK applies to each model call separately.
   *
   * This is the difference between a round that cannot cost more than v1 did and one that
   * can cost 12× as much. `maxOutputTokens: 32_000` reads like a ceiling on the bundle and
   * is not one under the loop: AI SDK 7 types it as `LanguageModelCallOptions.maxOutputTokens`
   * — "the values that were embedded in this particular model call" — so with
   * `stepCountIs(12)` the exposure was up to 384,000 output tokens for a single round,
   * against the 32,000 that `provider.generateObject` allowed the whole v1 call.
   *
   * Defaults to `maxOutputTokens`, which is the invariant worth keeping: a v2 round may
   * take as many steps as it likes and may not spend more than v1 spent on the same call.
   * That is 13× the output a converging round has been measured at (1.1–2.5k tokens, see
   * `measurements/2026-09-20-pre-v2-benchmark/runs/v2-first-shot/README.md`) and well under
   * the 48,608 a wandering one spent on 2026-09-21 without ever submitting.
   */
  maxTotalOutputTokens?: number;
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
 *
 * **Batch shape.** `lookup` accepts either `{name: string}` or `{names: string[]}`. For
 * the batch form, the dashboard benefits from one row per name (it shows "the model
 * looked up 4 things", not "the model made one tool call"). We detect the batch shape
 * here from the args and emit one tool-call / tool-result pair per name. The
 * `submit_answer` tool is single-shot, so this special-case only fires for `lookup`.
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
      const started = Date.now();

      // Expand batch args into per-name args so the event log has one row per name.
      // The tool-call events carry the original args (so the dashboard can group them
      // back into the same call), and the per-name rows carry one entry each.
      const batchNames = name === "lookup" ? extractLookupNames(args) : undefined;

      if (batchNames !== undefined) {
        // One tool-call row that says "this is a batch", with the args it received.
        onToolEvent?.({ kind: "tool-call", name, args, t: callT });
        try {
          const result = await Promise.resolve(userExecute(args));
          const resultStr = typeof result === "string" ? result : String(result);
          // Emit one tool-result per name so the dashboard can render them as siblings.
          // The same `t` and `durationMs` go on all of them — they shared one execution.
          const perNameDuration = Date.now() - started;
          // The first row carries the full result body; the rest carry empty results so
          // the dashboard's existing rendering logic (one tool-result per row) just works
          // and a "show full result" toggle can collapse them. We mark the first by
          // including the body; later rows are children of the same logical call.
          for (let i = 0; i < batchNames.length; i++) {
            const isFirst = i === 0;
            onToolEvent?.({
              kind: "tool-result",
              name,
              result: isFirst ? resultStr : "",
              ok: true,
              t: Date.now() - roundStart,
              durationMs: perNameDuration,
              ...(isFirst ? {} : { batchSibling: true, batchOf: batchNames[0] }),
            });
          }
          return resultStr;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          // Same per-name fan-out on error: every name in the batch gets a failed row.
          const perNameDuration = Date.now() - started;
          for (let i = 0; i < batchNames.length; i++) {
            const isFirst = i === 0;
            onToolEvent?.({
              kind: "tool-result",
              name,
              ok: false,
              error: message,
              t: Date.now() - roundStart,
              durationMs: perNameDuration,
              ...(isFirst ? {} : { batchSibling: true, batchOf: batchNames[0] }),
            });
          }
          throw err;
        }
      }

      // Single-name path — unchanged from the pre-batch behaviour.
      onToolEvent?.({ kind: "tool-call", name, args, t: callT });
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
 * Pull the list of names out of a `lookup` tool call's args. Returns `undefined` if the
 * args are the single-name shape, `string[]` if they are the batch shape. The agent
 * uses this to fan out one lifecycle row per name so the dashboard's per-step view
 * shows every looked-up name on its own row.
 */
function extractLookupNames(args: unknown): string[] | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const a = args as { name?: unknown; names?: unknown };
  if (Array.isArray(a.names) && a.names.every((n): n is string => typeof n === "string")) {
    return a.names;
  }
  return undefined;
}

/**
 * The v2 entry point. Returns the structured answer plus the total usage.
 *
 * Drives an `aiGenerateText({ tools, stopWhen: [hasToolCall("submit_answer"), stepCountIs(N)] })`
 * loop. The structured answer is exposed as a `submit_answer` tool whose `inputSchema` is
 * the caller's schema — the model is told to call it when done, with the schema-typed
 * arguments. It is **terminal**: the step that calls it ends the loop, and the step budget
 * is only a backstop for a model that never answers. After the loop, we read the one
 * `submit_answer` tool call's `input` as the answer.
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

  // The round's total output ceiling. Defaults to the per-call ceiling so that "a bundle
  // call may not exceed what v1 spent on one" stays true under the loop — see
  // `maxTotalOutputTokens`. `maxSteps` and this are both backstops for a model that never
  // answers; the step count bounds the turns, this bounds what they can cost.
  const totalOutputBudget = options.maxTotalOutputTokens ?? options.maxOutputTokens;

  const result = await aiGenerateText({
    model,
    system: options.system,
    prompt: options.prompt,
    tools: sdkTools,
    stopWhen: [
      hasToolCall(submitAnswer.name),
      stepCountIs(options.maxSteps ?? 12),
      // `undefined` budget means the caller set no per-call ceiling either, so there is
      // nothing to enforce and only the step count applies.
      ...(totalOutputBudget === undefined ? [] : [totalOutputTokensIs(totalOutputBudget)]),
    ],
    maxOutputTokens: options.maxOutputTokens,
    ...(providerOptions === undefined ? {} : { providerOptions }),
  });

  const usage = usageOf(
    provider.name,
    provider.model,
    result.usage,
    result.response.modelId
  );

  // The answer is the one `submit_answer` call in the run. `hasToolCall("submit_answer")`
  // in `stopWhen` ends the loop on the step that calls it, so there is exactly one — the
  // model gets no chance to submit again after seeing the tool result, and a round never
  // pays for a second copy of the same bundle.
  const answerCall = result.toolCalls.find((c) => c.toolName === submitAnswer.name);
  if (answerCall === undefined) {
    // **Say which backstop stopped it.** The 2026-09-21 battery read this as "the prompt got
    // bigger and the model gave up narrating" and spent the next fix on the prompt, when what
    // had actually happened was a round that spent 48,608 output tokens and was stopped by
    // the step count. Those are different defects with different fixes, and the message a
    // reader gets six weeks later is the only thing telling them which one they are looking
    // at. A cost ceiling and a step ceiling are the two facts worth carrying.
    const spent = result.usage.outputTokens ?? 0;
    const why =
      totalOutputBudget !== undefined && spent >= totalOutputBudget
        ? `it spent ${spent.toLocaleString()} output tokens, at or over the ${totalOutputBudget.toLocaleString()} this round is allowed`
        : `it stopped after ${result.steps.length} step(s) having spent ${spent.toLocaleString()} output tokens`;
    throw new LlmAnswerUnusableError(
      `${provider.name}/${provider.model} did not submit an answer — ${why}`,
      { text: result.text, usage }
    );
  }

  // The SDK parses `input` against the tool's `inputSchema` (our zod schema), so by the
  // time we read it here it's already typed. If the model emits something that doesn't fit,
  // the SDK throws synchronously and we never get here — that throw bubbles up unchanged.
  return { object: answerCall.input as z.infer<S>, usage };
}

/**
 * A stop condition that ends the loop once the steps so far have spent `budget` output
 * tokens between them.
 *
 * The SDK ships `stepCountIs` and `hasToolCall` but nothing for money: `maxOutputTokens`
 * is per model call, so on its own it does not bound a loop at all. This is the missing
 * half, and it is what keeps a round's worst case equal to v1's rather than 12× it.
 *
 * `>=` rather than `>` so a round that lands exactly on the budget stops rather than
 * starting one more step it cannot finish.
 */
function totalOutputTokensIs(budget: number): (options: { steps: Array<{ usage?: { outputTokens?: number } }> }) => boolean {
  return ({ steps }) =>
    steps.reduce((total, step) => total + (step.usage?.outputTokens ?? 0), 0) >= budget;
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

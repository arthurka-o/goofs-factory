/**
 * The AI SDK calls behind the `Model` port: one structured answer, or one chat turn.
 *
 * A stage is one structured-output call with no tools — the whole platform surface is in its
 * system prompt, so there is nothing to look up. A chat turn is a tool loop over a working copy.
 * The vendors every measurement came from answer structured output as text rather than in a tool
 * call, and the SDK's object mode forces a tool choice that would kill a tool loop, which is what
 * `LlmVendor.answer` is for.
 */
import {
  generateObject,
  generateText,
  NoObjectGeneratedError,
  stepCountIs,
  tool,
  type LanguageModel,
  type ToolSet,
} from "ai";
import { parseAnswerAsText, usageOf, type LlmVendor } from "@goofs/llm";
import type { z } from "zod";
import {
  addUsage,
  type Caps,
  type ChatRequest,
  type CompleteRequest,
  type Emit,
  type Model,
  type StopReason,
  type Tool,
  type Usage,
} from "./ports";

/** One attempt at a structured answer: the answer, or why it cannot be used. */
type Attempt<S extends z.ZodTypeAny> =
  | { object: z.infer<S>; usage: Usage }
  | { reason: string; text: string; usage: Usage; cause?: unknown };

/** The parts of a step this file reads. */
type Step = { toolCalls: unknown[]; usage: { outputTokens?: number } };

/**
 * The model answered, was billed for it, and the answer could not be used — distinct from an auth or
 * transport failure, which produced no tokens, so retrying this one is reasonable. Carries the usage
 * because the caller's metering runs on the success path, and `text` because the raw answer is the
 * only evidence of why a prompt is failing.
 */
export class AnswerUnusableError extends Error {
  constructor(message: string, readonly usage: Usage, readonly text: string, cause?: unknown) {
    super(message, { cause });
    this.name = "AnswerUnusableError";
  }
}

const spentOutput = (steps: Step[]): number =>
  steps.reduce((total, step) => total + (step.usage.outputTokens ?? 0), 0);

/**
 * Which condition ended the loop. A last step that still wants tools was cut off by a ceiling, and
 * which one is the difference between "the model stopped" and "it ran out of budget mid-edit" —
 * different defects with different fixes, and this is the only thing that says which.
 */
function stoppedBy(steps: Step[], caps: Caps): StopReason {
  const last = steps.at(-1);
  if (last === undefined || last.toolCalls.length === 0) return "model";
  return spentOutput(steps) >= (caps.totalOutput ?? caps.output) ? "budget" : "steps";
}

/** Wraps each tool, because `Tool` has no event hook and this is the thing that knows the turn. */
function instrument(tools: Tool[], emit: Emit, turn: number): ToolSet {
  return Object.fromEntries(
    tools.map((t) => [
      t.name,
      tool({
        description: t.description,
        inputSchema: t.inputSchema,
        execute: async (args: unknown) => {
          emit({ kind: "tool", turn, name: t.name, phase: "call", args });
          const started = Date.now();
          const row = (ok: boolean, extra: { result: string } | { error: string }) =>
            emit({ kind: "tool", turn, name: t.name, phase: "result", ok, ...extra, ms: Date.now() - started });
          try {
            const output = await t.execute(args);
            row(true, { result: output });
            return output;
          } catch (err) {
            row(false, { error: err instanceof Error ? err.message : String(err) });
            throw err;
          }
        },
      }),
    ])
  );
}

export function createModel(vendor: LlmVendor): Model {
  const languageModel = (): LanguageModel => {
    if (vendor.languageModel === undefined) {
      throw new Error(`${vendor.name} has no model — the harness needs a real vendor`);
    }
    return vendor.languageModel;
  };
  const offShape = `${vendor.name}/${vendor.model} answered outside the requested schema`;
  const optionsFor = (caps: Caps) => vendor.reasoning(vendor.reasoningDefault ?? caps.reasoning);
  const usageOfCall = (usage: Parameters<typeof usageOf>[2], modelId: string | undefined, started: number): Usage => ({
    ...usageOf(vendor.name, vendor.model, usage, modelId),
    latencyMs: Date.now() - started,
  });

  /** One structured answer: `generateObject`, or text plus a schema footer for a vendor that answers in text. */
  async function structured<S extends z.ZodTypeAny>(req: CompleteRequest<S>, prompt: string): Promise<Attempt<S>> {
    const started = Date.now();
    const common = {
      model: languageModel(),
      system: req.system,
      maxOutputTokens: req.caps.output,
      abortSignal: req.signal,
      providerOptions: optionsFor(req.caps),
    };
    if (vendor.answer === "json") {
      // The registry sets `schemaFooter` alongside `answer: "json"`. At the tail, so the bytes two
      // calls share stay in front of it and a prefix cache can still hit them.
      const result = await generateText({ ...common, prompt: prompt + vendor.schemaFooter!(req.schema) });
      const usage = usageOfCall(result.usage, result.response.modelId, started);
      try {
        const object = parseAnswerAsText(result.text, req.schema, vendor.name, vendor.model);
        return { object: object as z.infer<S>, usage };
      } catch (err) {
        return { reason: offShape, text: result.text, usage, cause: err };
      }
    }
    try {
      const result = await generateObject({ ...common, prompt, schema: req.schema });
      const usage = usageOfCall(result.usage, result.response.modelId, started);
      return { object: result.object as z.infer<S>, usage };
    } catch (err) {
      // Anything else — auth, balance, transport — produced no tokens, and is not ours to dress up.
      if (!NoObjectGeneratedError.isInstance(err)) throw err;
      const usage = usageOfCall(err.usage, err.response?.modelId, started);
      return { reason: offShape, text: err.text ?? "", usage, cause: err };
    }
  }

  return {
    name: vendor.name,
    model: vendor.model,

    async complete<S extends z.ZodTypeAny>(req: CompleteRequest<S>) {
      const first = await structured(req, req.prompt);
      if ("object" in first) return first;
      // One retry, and only one: an off-shape answer is usually on-shape the second time, and a
      // third call is spend. The first attempt was billed, so its usage belongs to the answer.
      const retry = await structured(req, [req.prompt, req.retryNote].filter(Boolean).join("\n\n"));
      const usage = addUsage(first.usage, [retry.usage]);
      if ("object" in retry) return { object: retry.object, usage };
      throw new AnswerUnusableError(retry.reason, usage, retry.text, retry.cause);
    },

    async chat(req: ChatRequest) {
      const started = Date.now();
      const result = await generateText({
        model: languageModel(),
        system: req.system,
        messages: req.messages,
        tools: instrument(req.tools, req.emit, req.turn),
        stopWhen: [
          stepCountIs(req.caps.steps ?? 1),
          // `maxOutputTokens` is per model call, so on its own it does not bound a loop at all: a
          // twenty-step turn could spend twenty times the budget.
          ({ steps }) => spentOutput(steps) >= (req.caps.totalOutput ?? req.caps.output),
        ],
        maxOutputTokens: req.caps.output,
        abortSignal: req.signal,
        providerOptions: optionsFor(req.caps),
      });
      return {
        // Every step's messages, not `response.messages`: in `ai@7` that is the final step alone,
        // and appending it would drop the tool calls the earlier steps made.
        messages: result.responseMessages,
        text: result.text,
        usage: usageOfCall(result.usage, result.response.modelId, started),
        stopped: stoppedBy(result.steps, req.caps),
        steps: result.steps.length,
      };
    },
  };
}

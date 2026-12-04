/**
 * The AI SDK calls behind the `Model` port: one structured answer, or one chat turn.
 *
 * With tools, the answer is a terminal `submit_answer` tool call, so the model is free to use the
 * other tools first and the loop ends on the step that answers — without that the loop ran to the
 * step budget, took the last answer and threw the rest away. Without tools it is a plain
 * structured-output call, because the vendors every measurement came from answer in text, and the
 * SDK's object mode forces a tool choice that would kill a tool loop.
 */
import {
  generateObject,
  generateText,
  hasToolCall,
  NoObjectGeneratedError,
  stepCountIs,
  tool,
  type LanguageModel,
  type LanguageModelUsage,
  type Prompt,
  type StepResult,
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

/** The terminal tool that carries a structured answer. A domain name, so it cannot collide with a caller's. */
const SUBMIT = "submit_answer";

/** One attempt at a structured answer: the answer, or why it cannot be used. */
type Attempt<S extends z.ZodTypeAny> =
  | { object: z.infer<S>; usage: Usage }
  | { reason: string; text: string; usage: Usage; cause?: unknown };

/**
 * The model answered, was billed for it, and the answer could not be used — distinct from an auth
 * or transport failure, which produced no tokens, so retrying this one is reasonable. Carries the
 * usage because the caller's metering runs on the success path, and `text` because the raw answer
 * is the only evidence of why a prompt is failing.
 */
export class AnswerUnusableError extends Error {
  readonly usage: Usage;
  readonly text: string;

  constructor(message: string, options: { usage: Usage; text: string; cause?: unknown }) {
    super(message, { cause: options.cause });
    this.name = "AnswerUnusableError";
    this.usage = options.usage;
    this.text = options.text;
  }
}

const spentOutput = (steps: StepResult<ToolSet>[]): number =>
  steps.reduce((total, step) => total + (step.usage.outputTokens ?? 0), 0);

/**
 * Which condition ended the loop. A last step that still wants tools was cut off by a ceiling, and
 * which one is the difference between "the model stopped" and "it ran out of budget mid-edit" —
 * different defects with different fixes, and this is the only thing that says which.
 */
function stoppedBy(steps: StepResult<ToolSet>[], caps: Caps): StopReason {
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
          try {
            const result = await t.execute(args);
            const ms = Date.now() - started;
            emit({ kind: "tool", turn, name: t.name, phase: "result", ok: true, result, ms });
            return result;
          } catch (err) {
            const ms = Date.now() - started;
            const error = err instanceof Error ? err.message : String(err);
            emit({ kind: "tool", turn, name: t.name, phase: "result", ok: false, error, ms });
            throw err;
          }
        },
      }),
    ])
  );
}

/**
 * The answer, exposed as a tool. `execute` is a no-op: the SDK has parsed the arguments against the
 * schema by the time it would run, and a result could only tempt the model into another turn.
 */
function submitTool(schema: z.ZodTypeAny) {
  return tool({
    description:
      "Submit the structured answer. Call this exactly once, when you have everything you need: " +
      "the arguments are the answer itself.",
    inputSchema: schema,
    execute: () => "",
  });
}

export function createModel(vendor: LlmVendor): Model {
  const languageModel = (): LanguageModel => {
    if (vendor.languageModel === undefined) {
      throw new Error(`${vendor.name} has no model — the harness needs a real vendor`);
    }
    return vendor.languageModel;
  };
  const offShape = `${vendor.name}/${vendor.model} answered outside the requested schema`;
  const usageOfCall = (
    usage: LanguageModelUsage | undefined,
    modelId: string | undefined,
    started: number
  ): Usage => ({
    ...usageOf(vendor.name, vendor.model, usage, modelId),
    latencyMs: Date.now() - started,
  });

  /** One tool loop: the tool set, the caps' ceilings, and the terminal answer if there is one. */
  async function loop(
    prompt: Prompt,
    tools: ToolSet,
    caps: Caps,
    signal: AbortSignal,
    terminal?: string
  ) {
    const started = Date.now();
    const result = await generateText({
      model: languageModel(),
      ...prompt,
      tools,
      stopWhen: [
        ...(terminal === undefined ? [] : [hasToolCall(terminal)]),
        stepCountIs(caps.steps),
        // `maxOutputTokens` is per model call, so on its own it does not bound a loop at all: a
        // twelve-step round could spend twelve times the budget.
        ({ steps }) => spentOutput(steps) >= (caps.totalOutput ?? caps.output),
      ],
      maxOutputTokens: caps.output,
      abortSignal: signal,
      providerOptions: vendor.reasoning(vendor.reasoningDefault ?? caps.reasoning),
    });
    return { result, usage: usageOfCall(result.usage, result.response.modelId, started) };
  }

  /** No tools: a plain structured-output call, or text plus a schema footer for a vendor that answers in text. */
  async function structured<S extends z.ZodTypeAny>(
    req: CompleteRequest<S>,
    prompt: string
  ): Promise<Attempt<S>> {
    const started = Date.now();
    const model = languageModel();
    const providerOptions = vendor.reasoning(vendor.reasoningDefault ?? req.caps.reasoning);
    if (vendor.answer === "json") {
      // The registry sets `schemaFooter` alongside `answer: "json"`. At the tail, so the bytes two
      // calls share stay in front of it and a prefix cache can still hit them.
      const result = await generateText({
        model,
        system: req.system,
        prompt: prompt + vendor.schemaFooter!(req.schema),
        maxOutputTokens: req.caps.output,
        abortSignal: req.signal,
        providerOptions,
      });
      const usage = usageOfCall(result.usage, result.response.modelId, started);
      try {
        const object = parseAnswerAsText(result.text, req.schema, vendor.name, vendor.model);
        return { object: object as z.infer<S>, usage };
      } catch (err) {
        return { reason: offShape, text: result.text, usage, cause: err };
      }
    }
    try {
      const result = await generateObject({
        model,
        system: req.system,
        prompt,
        schema: req.schema,
        maxOutputTokens: req.caps.output,
        abortSignal: req.signal,
        providerOptions,
      });
      const usage = usageOfCall(result.usage, result.response.modelId, started);
      return { object: result.object as z.infer<S>, usage };
    } catch (err) {
      // Anything else — auth, balance, transport — produced no tokens, and is not ours to dress up.
      if (!NoObjectGeneratedError.isInstance(err)) throw err;
      const usage = usageOfCall(err.usage, err.response?.modelId, started);
      return { reason: offShape, text: err.text ?? "", usage, cause: err };
    }
  }

  async function attempt<S extends z.ZodTypeAny>(
    req: CompleteRequest<S>,
    prompt: string
  ): Promise<Attempt<S>> {
    if (req.tools.length === 0) return structured(req, prompt);
    const tools = { ...instrument(req.tools, req.emit, req.turn), [SUBMIT]: submitTool(req.schema) };
    const { result, usage } = await loop(
      { system: req.system, prompt },
      tools,
      req.caps,
      req.signal,
      SUBMIT
    );
    const call = result.toolCalls.find((c) => c.toolName === SUBMIT);
    if (call === undefined) {
      const why = stoppedBy(result.steps, req.caps);
      return { reason: `${vendor.name}/${vendor.model} did not submit an answer — stopped on ${why}`, text: result.text, usage };
    }
    // The SDK validates the arguments against the schema, so `invalid` means the model answered
    // outside the shape, and those raw arguments are the only evidence of why.
    if (call.invalid) {
      return { reason: offShape, text: JSON.stringify(call.input), usage };
    }
    return { object: call.input as z.infer<S>, usage };
  }

  return {
    name: vendor.name,
    model: vendor.model,

    async complete<S extends z.ZodTypeAny>(req: CompleteRequest<S>) {
      const first = await attempt(req, req.prompt);
      if ("object" in first) return first;
      // One retry, and only one: an off-shape answer is usually on-shape the second time, and a
      // third call is spend. The first attempt was billed, so its usage belongs to the answer.
      const retry = await attempt(req, [req.prompt, req.retryNote].filter(Boolean).join("\n\n"));
      const usage = addUsage(first.usage, [retry.usage]);
      if ("object" in retry) return { object: retry.object, usage };
      throw new AnswerUnusableError(retry.reason, { usage, text: retry.text, cause: retry.cause });
    },

    async chat(req: ChatRequest) {
      const { result, usage } = await loop(
        { system: req.system, messages: req.messages },
        instrument(req.tools, req.emit, req.turn),
        req.caps,
        req.signal
      );
      return {
        // Every step's messages, not `response.messages`: in `ai@7` that is the final step alone,
        // and appending it would drop the tool calls the earlier steps made.
        messages: result.responseMessages,
        text: result.text,
        usage,
        stopped: stoppedBy(result.steps, req.caps),
        steps: result.steps.length,
      };
    },
  };
}

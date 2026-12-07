import type { z } from "zod";
import type { ModelMessage } from "ai";
import type { GoofBundleFiles, PlatformId } from "@goofs/goof-sdk";
import type { Problem, RunEvent, Scenario, Usage } from "@goofs/types";

export type {
  Problem,
  RunEvent,
  Usage,
  Scenario,
  ScenarioProblem,
  SubmittedScenario,
  TriageReport,
} from "@goofs/types";
export type { PlatformId } from "@goofs/goof-sdk";

/** A bundle is a set of files, always read and written as one unit: path -> contents. */
export type BundleFiles = GoofBundleFiles;

/** How hard the model should think. Named for the effect; each vendor's spelling stays in `@goofs/llm`. */
export type Reasoning = "none" | "low" | "high";

/** One stage's budget. A stage is a single call; only a chat turn, which has a tool loop, sets the bounds. */
export interface Caps {
  output: number;
  reasoning: Reasoning;
  steps?: number;
  totalOutput?: number;
}

/** Static validation. Pure: no model, no process, no disk. */
export type Check = (
  files: BundleFiles,
  ctx: { scenarios: Scenario[]; platforms: PlatformId[] }
) => Problem[];

/** Runs the bundle's own `logic.test.ts`. The runtime implements it in a child process. */
export type RunTests = (files: BundleFiles, signal: AbortSignal) => Promise<Problem[]>;

/** A tool the model may call. The loop knows nothing about any specific tool. */
export interface Tool {
  name: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  execute(args: unknown): Promise<string> | string;
}

export type Emit = (event: RunEvent) => void;

/**
 * One call, one structured answer, no tools: the whole platform surface is in the system prompt,
 * so there is nothing for a stage to look up.
 */
export interface CompleteRequest<S extends z.ZodTypeAny> {
  system: string;
  prompt: string;
  schema: S;
  caps: Caps;
  signal: AbortSignal;
  /** Appended to the prompt on the one retry after an unusable answer. */
  retryNote?: string;
}

export interface ChatRequest {
  system: string;
  messages: ModelMessage[];
  tools: Tool[];
  caps: Caps;
  signal: AbortSignal;
  emit: Emit;
  turn: number;
}

export type StopReason = "model" | "steps" | "budget";

export interface Model {
  readonly name: string;
  readonly model: string;
  /**
   * A vendor that answers in text rather than a tool call gets the schema at the tail of the prompt and its answer parsed.
   * At most one retry on an unusable answer.
   */
  complete<S extends z.ZodTypeAny>(
    req: CompleteRequest<S>
  ): Promise<{ object: z.infer<S>; usage: Usage }>;
  /** One turn of a conversation with tools. Returns the messages to append to the history. */
  chat(req: ChatRequest): Promise<{
    messages: ModelMessage[];
    text: string;
    usage: Usage;
    stopped: StopReason;
    /** How many model calls the loop made. */
    steps: number;
  }>;
}

/** A real bundle the prompts show as the worked example. */
export interface WorkedExample {
  description: string;
  files: BundleFiles;
}

/**
 * Absent counts stay undefined, never 0; latencyMs is summed, not averaged.
 * cachedInputTokens and reasoningTokens are subsets of the counts beside them, not part of them.
 */
export function addUsage(base: Usage, extra: Usage[]): Usage {
  if (extra.length === 0) return base;
  const all = [base, ...extra];
  const sum = (pick: (u: Usage) => number | undefined): number | undefined =>
    all.some((u) => pick(u) !== undefined)
      ? all.reduce((total, u) => total + (pick(u) ?? 0), 0)
      : undefined;
  const cached = sum((u) => u.cachedInputTokens);
  const reasoning = sum((u) => u.reasoningTokens);
  const latency = sum((u) => u.latencyMs);
  return {
    provider: base.provider,
    model: base.model,
    inputTokens: all.reduce((total, u) => total + u.inputTokens, 0),
    outputTokens: all.reduce((total, u) => total + u.outputTokens, 0),
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
    ...(latency === undefined ? {} : { latencyMs: latency }),
  };
}

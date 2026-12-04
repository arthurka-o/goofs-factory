/**
 * Everything the harness needs from the outside world, and nothing else.
 *
 * The harness never touches the database, the filesystem, esbuild or HTTP. A model is a port,
 * running a bundle's own tests is a port (the runtime does it in a child process), and so is
 * emitting an event. Static validation is *not* a port: it is pure and has one implementation,
 * so it lives inside the harness. That is what lets the whole generation path be driven by a
 * scripted model in a unit test.
 */
import type { z } from "zod";
import type { ModelMessage } from "ai";
import type { GoofBundleFiles, PlatformId } from "@goofs/goof-sdk";
import type {
  Problem,
  RunEvent,
  Scenario,
  ScenarioProblem,
  SubmittedScenario,
  TriageReport,
  Usage,
} from "@goofs/types";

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

/** One stage's budget. `output` is per model call; `totalOutput` bounds a whole tool loop. */
export interface Caps {
  output: number;
  steps: number;
  totalOutput?: number;
  reasoning: Reasoning;
}

/** Static validation. Pure: no model, no process, no disk. */
export type Check = (
  files: BundleFiles,
  ctx: { scenarios: Scenario[]; platforms: PlatformId[] }
) => Problem[];

/** Runs the bundle's own `logic.test.ts`. The runtime implements it in a child process. */
export type RunTests = (files: BundleFiles, signal: AbortSignal) => Promise<Problem[]>;

/** Declarations for the named SDK members, or a note saying which names were not found. */
export type Lookup = (names: string[]) => string;

/** A tool the model may call. The loop knows nothing about any specific tool. */
export interface Tool {
  name: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  execute(args: unknown): Promise<string> | string;
}

export type Emit = (event: RunEvent) => void;

export interface CompleteRequest<S extends z.ZodTypeAny> {
  system: string;
  prompt: string;
  schema: S;
  tools: Tool[];
  caps: Caps;
  signal: AbortSignal;
  /** Where tool rows go, and the turn they belong to. A stage's tools report turn 0. */
  emit: Emit;
  turn: number;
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

/**
 * Why a turn's tool loop ended. `model` is the ordinary exit; the other two are backstops, and
 * which one fired is the difference between "the model stopped" and "it ran out of budget
 * mid-edit" — a distinction worth keeping, because they have different fixes.
 */
export type StopReason = "model" | "steps" | "budget";

export interface Model {
  readonly name: string;
  readonly model: string;
  /**
   * One call, one structured answer. With tools, the answer arrives as a terminal
   * `submit_answer` tool call so the model is free to use the other tools first; with no tools
   * it is a plain structured-output call, which is what the vendors that answer in text rather
   * than in a tool call need. One retry on an unusable answer.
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
 * Adds up what several calls cost, for a caller that made more than one.
 *
 * `cachedInputTokens` and `reasoningTokens` are subsets of the counts they sit beside, so they
 * are summed alongside them or the total stops adding up. Absent stays absent: if no call
 * reported one, the total did not learn it, and a zero would claim otherwise. `latencyMs` is
 * summed rather than averaged — the streamer waited for all of it.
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

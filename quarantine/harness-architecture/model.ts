import {
  generateText,
  streamText,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type StopCondition,
  type ToolApprovalConfiguration,
  type ToolSet,
} from "ai";

/**
 * The ai@7 seam.
 *
 * The SDK is the substrate; the loop is ours. This is the only file that knows the
 * SDK's shapes — everywhere else the harness speaks its own vocabulary.
 */

export interface ModelSettings {
  /** The model. Which one is a configuration choice, not a design one. */
  model: LanguageModel;
  /** The ceiling for one model call. The SDK applies this per call, not per round. */
  maxOutputTokens?: number;
  temperature?: number;
}

export interface CompleteRequest {
  system?: string;
  prompt: string;
}

export interface CompleteResult {
  text: string;
  usage: LanguageModelUsage;
}

export interface RunRequest {
  system?: string;
  messages: ModelMessage[];
  tools: ToolSet;
  /** The gate. A tool marked "user-approval" waits for the streamer here. */
  approval?: ToolApprovalConfiguration<ToolSet, unknown>;
  /** When to stop. Ours — the SDK ships only stepCountIs and hasToolCall. */
  stopWhen: StopCondition<ToolSet>[];
}

export interface RunResult {
  text: string;
  /** The messages the call produced, so the conversation can continue. */
  messages: ModelMessage[];
  usage: LanguageModelUsage;
}

export type ChatRequest = RunRequest;

export interface ChatResult {
  /** The reply, chunk by chunk, as the model produces it. */
  text: AsyncIterable<string>;
  messages: ModelMessage[];
}

/**
 * The model's three shapes.
 *
 * The phases use one of these three, and that is the whole reason the phases have a
 * `shape` field.
 */
export interface Model {
  /** One shot. A prompt in, text out. No tools, no loop. */
  complete(request: CompleteRequest): Promise<CompleteResult>;
  /** With tools. The model calls them until the stop condition says stop. */
  run(request: RunRequest): Promise<RunResult>;
  /** A conversation. The model replies, with tools, and the reply streams. */
  chat(request: ChatRequest): Promise<ChatResult>;
}

export function createModel(settings: ModelSettings): Model {
  void settings;
  throw new Error("not implemented");
}
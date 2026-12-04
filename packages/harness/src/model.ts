/** Unit A. The AI SDK calls behind the `Model` port: one structured answer, or one chat turn. */
import type { LlmProvider } from "@goofs/llm";
import type { Model } from "./ports";

export function createModel(_vendor: LlmProvider): Model {
  throw new Error("not implemented");
}

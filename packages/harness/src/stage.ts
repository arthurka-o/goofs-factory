/** Unit F. The one-shot stage runner: one call, one answer, one correction, events. */
import type { z } from "zod";
import type { StageName, Usage } from "@goofs/types";
import type { Caps, Emit, Model, Tool } from "./ports";

export interface StageContext {
  model: Model;
  emit: Emit;
  signal: AbortSignal;
}

export interface StageSpec<S extends z.ZodTypeAny> {
  name: StageName;
  /** Already rendered. The runner never assembles prompt text. */
  system: string;
  prompt: string;
  schema: S;
  tools?: Tool[];
  caps: Caps;
  /**
   * Inspects the answer and returns a correction to ask once more with, or `""` for none. The
   * tests stage uses it for "a sentence has no case" and "the file does not compile".
   */
  after?: (object: z.infer<S>) => string | Promise<string>;
}

export interface StageResult<S extends z.ZodTypeAny> {
  object: z.infer<S>;
  usage: Usage;
  /** 1, or 2 when the `after` hook asked again. */
  attempts: number;
}

export async function runStage<S extends z.ZodTypeAny>(
  _ctx: StageContext,
  _spec: StageSpec<S>
): Promise<StageResult<S>> {
  throw new Error("not implemented");
}

/** Unit F. The stage runner: one call, one answer, its corrections, events. */
import type { z } from "zod";
import type { StageName, Usage } from "@goofs/types";
import { AnswerUnusableError } from "./model";
import { renderPrompt } from "./prompts";
import { addUsage, type Caps, type Emit, type Model } from "./ports";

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
  caps: Caps;
  /**
   * Inspects the answer and returns a correction to ask again with, or `""` for none. The tests
   * stage uses it for "a sentence has no case" and "the file does not compile".
   */
  after?: (object: z.infer<S>) => string | Promise<string>;
  /** How many corrections one stage may spend. Drawn answers miss a lot; a code stage cannot afford many. */
  corrections?: number;
}

export interface StageResult<S extends z.ZodTypeAny> {
  object: z.infer<S>;
  usage: Usage;
  /** How many calls the stage made: one, plus each correction it asked for. */
  attempts: number;
}

export async function runStage<S extends z.ZodTypeAny>(
  ctx: StageContext,
  spec: StageSpec<S>
): Promise<StageResult<S>> {
  const { emit, signal } = ctx;
  emit({ kind: "stage", stage: spec.name, status: "started" });
  // The note the model port appends when a vendor answers off-shape. A stage has no other retry.
  const retryNote = renderPrompt("retry", {});
  const ask = (prompt: string) =>
    ctx.model.complete({ system: spec.system, prompt, schema: spec.schema, caps: spec.caps, signal, retryNote });

  try {
    let answer = await ask(spec.prompt);
    let attempts = 1;
    const limit = spec.corrections ?? 1;
    // Every answer is inspected, the first and each correction: an unchecked retry is how a worse
    // answer replaces a rejected one.
    let correction = (await spec.after?.(answer.object)) ?? "";

    while (correction !== "" && attempts <= limit) {
      emit({ kind: "retry", stage: spec.name, reason: correction });
      // Appended, never inserted: a vendor's prefix cache keys on the prompt's leading bytes, and
      // most of what this call reads is served from it.
      const again = await ask(`${spec.prompt}\n\n${correction}`);
      answer = { object: again.object, usage: addUsage(answer.usage, [again.usage]) };
      attempts += 1;
      correction = (await spec.after?.(answer.object)) ?? "";
    }

    emit({ kind: "stage", stage: spec.name, status: "ok", usage: answer.usage });
    return { ...answer, attempts };
  } catch (err) {
    if (err instanceof AnswerUnusableError) {
      // The one failure that was billed and produced something: the raw answer is the only
      // evidence of why the prompt is failing, so it goes in the stream before the throw.
      emit({ kind: "error", stage: spec.name, message: err.message, text: err.text, usage: err.usage });
    } else {
      emit({ kind: "stage", stage: spec.name, status: signal.aborted ? "cancelled" : "failed" });
    }
    throw err;
  }
}

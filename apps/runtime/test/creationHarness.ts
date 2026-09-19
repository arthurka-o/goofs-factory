import { and, eq } from "drizzle-orm";
import { generationEvents, generationRuns } from "@goofs/db";
import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  LlmObjectCompletion,
  LlmProvider,
} from "@goofs/llm";

/**
 * Shared bits for the creation-flow tests.
 *
 * The describes in `creation.*.test.ts` all drive a `GenerationJobs` against a scripted LLM
 * provider, so the script-dispatch logic and a couple of small DB helpers live here once
 * rather than being copied into every split file.
 */

/** A triage answer that waves everything through. */
export const PASSES_TRIAGE = {
  verdict: "build",
  reason: "ordinary",
  missing: "",
  dropped: "",
  buildable: "",
} as const;

/**
 * A drafted scenario set, and the sentences a bundle built from it has to be named after.
 *
 * Bingo's own test names, because that is the bundle every job here answers with: the
 * sentence-to-test binding is checked at validation, so a draft of anything else would fail
 * every round for a reason that has nothing to do with what is under test.
 */
export const BINGO_SENTENCES = [
  "a square can be marked and unmarked from the panel",
  "the streamer can write the squares",
  "writing the squares does not move the marks",
];

export const DRAFTS_SCENARIOS = {
  scenarios: BINGO_SENTENCES.map((text) => ({ text, outward: false })),
};

/** What the review screen sends back when the streamer approves the draft untouched. */
export const APPROVED = BINGO_SENTENCES.map((text) => ({ text, outward: false, edited: false }));

/** Nothing is a problem, and nothing was reclassified. */
export const SCENARIOS_PASS = { problems: [], outward: [] };

/**
 * A provider that answers from a script, so the whole job — triage, rounds, metering,
 * persistence — runs with no vendor and no bill. `real: true` because the runner refuses the
 * fixture provider by design, and what is under test here is everything that happens *around*
 * the model call.
 *
 * A job now makes several *shapes* of call, so the script is dispatched by which schema
 * arrived rather than by call order. Order would work today and would silently answer the
 * wrong question the moment a step is added in front of another — which is exactly what
 * triage, and then drafting, each did to this file.
 */
export function scriptedProvider(
  answer: ReturnType<typeof answerFor>,
  triage: object = PASSES_TRIAGE,
  scenarios: object = DRAFTS_SCENARIOS,
  judgement: object = SCENARIOS_PASS
): LlmProvider {
  // The acceptance tests are their own call now, answered with the same bundle's own test
  // file — the runner really runs it against the bundle, so the two have to come from the
  // same place or every round fails for a reason that is nothing to do with what is tested.
  const { tests, ...bundle } = answer;
  return {
    name: "scripted",
    real: true,
    model: "scripted-1",
    async generateText(_options: GenerateTextOptions) {
      throw new Error("the pipeline should never ask for prose");
    },
    async generateObject<T>(options: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      const scripted =
        first(options, triage) ??
        first(options, judgement) ??
        first(options, scenarios) ??
        first(options, { tests }) ??
        options.schema.parse(bundle);
      return {
        object: scripted,
        usage: {
          provider: "scripted",
          model: "scripted-1",
          inputTokens: 100,
          outputTokens: 200,
        },
      };
    },
  };
}

/**
 * Same shape as {@link scriptedProvider}, but the round answer cycles through several bundles
 * instead of repeating one.
 *
 * Exists for the one case a single fixed answer cannot exercise: a run that genuinely never
 * converges *without* two consecutive rounds ever reporting the identical failure — the loop's
 * stagnation check only stops a round that repeated its predecessor exactly, so a script that
 * always answers the same way stops early now (see the "stuck" describe block below) rather
 * than running to the cap.
 */
export function scriptedProviderVaryingRounds(
  answers: ReturnType<typeof answerFor>[],
  triage: object = PASSES_TRIAGE,
  scenarios: object = DRAFTS_SCENARIOS,
  judgement: object = SCENARIOS_PASS
): LlmProvider {
  const tests = answers[0].tests;
  const bundles = answers.map(({ tests: _tests, ...bundle }) => bundle);
  let call = 0;
  return {
    name: "scripted",
    real: true,
    model: "scripted-1",
    async generateText(_options: GenerateTextOptions) {
      throw new Error("the pipeline should never ask for prose");
    },
    async generateObject<T>(options: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      const scripted =
        first(options, triage) ??
        first(options, judgement) ??
        first(options, scenarios) ??
        first(options, { tests });
      const object = scripted ?? options.schema.parse(bundles[Math.min(call, bundles.length - 1)]);
      if (scripted === undefined) call++;
      return {
        object,
        usage: {
          provider: "scripted",
          model: "scripted-1",
          inputTokens: 100,
          outputTokens: 200,
        },
      };
    },
  };
}

/**
 * The first script whose shape the asked-for schema accepts.
 *
 * Ordered narrowest first: the scenario-triage answer and the draft are both objects of
 * arrays, and a draft parsed as a judgement would answer the wrong call with a plausible
 * value — which is the failure mode that made dispatch-by-order unusable here in the first
 * place.
 */
function first<T>(options: GenerateObjectOptions<T>, script: object): T | undefined {
  const parsed = options.schema.safeParse(script);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Both answers a generation needs, off one file set on disk.
 *
 * `tests` is no longer a field of the bundle answer — `logic.test.ts` is written by its own
 * call before the first round and handed back to every round as fixed input — so it is split
 * out of the object before the bundle is parsed.
 */
export function answerFor(files: GoofBundleFiles) {
  return {
    name: "Scripted Goof",
    summary: "what the model says it wrote",
    state: files["state.ts"],
    controls: files["controls.ts"],
    logic: files["logic.ts"],
    capabilities: files["capabilities.ts"],
    view: files["view.tsx"] ?? "",
    tests: files[BUNDLE_TEST] ?? "",
    caveats: [] as string[],
  };
}

/**
 * The `round` events of a run, oldest first. Replaces the `goof_generation_attempts` rows.
 * Takes the db explicitly rather than closing over it, so the helper works across the split
 * test files where each has its own scratch db.
 */
export function roundEvents(
  db: import("@goofs/db").Db,
  runId: string
): Array<{ seq: number; [key: string]: unknown }> {
  return (
    db
      .select()
      .from(generationEvents)
      .where(and(eq(generationEvents.runId, runId), eq(generationEvents.kind, "round")))
      .all()
  ).sort((a, b) => a.seq - b.seq);
}

export function runRow(db: import("@goofs/db").Db, runId: string): unknown {
  const [row] = db.select().from(generationRuns).where(eq(generationRuns.id, runId)).all();
  return row;
}

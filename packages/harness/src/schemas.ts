/** Schemas stay flat and every field is required; optional or nested fields break OpenAI-compatible vendors. */
import { z } from "zod";
import {
  BUNDLE_CAPABILITIES,
  BUNDLE_CONTROLS,
  BUNDLE_ENTRY,
  BUNDLE_STATE,
  BUNDLE_TEST,
  BUNDLE_VIEW,
} from "@goofs/goof-sdk";
import type { Scenario, ScenarioProblem, TriageReport } from "@goofs/types";
import type { BundleFiles } from "./ports";

/** About five sentences. The risk is a list nobody reads, and brevity is the only fix for that. */
export const MAX_SCENARIOS = 7;

/** A changelog longer than this is a summary nobody reads. */
export const MAX_CHANGELOG_LINES = 3;

export const triageSchema = z.object({
  verdict: z
    .enum(["build", "cannot_build", "will_not_build"])
    .describe(
      "build: the platform can do this. cannot_build: it needs something the platform does" +
        " not have. will_not_build: it asks for content Twitch's Terms of Service prohibits."
    ),
  reason: z
    .string()
    .describe(
      "One or two sentences addressed to the streamer, in their words. For a refusal this is" +
        " the whole of what they are told."
    ),
  missing: z
    .string()
    .describe("cannot_build only: the one capability the platform is missing, named plainly."),
  dropped: z
    .string()
    .describe("A partial yes: the clause that cannot be built, quoted or paraphrased."),
  buildable: z
    .string()
    .describe("A partial yes: the description to build from, that clause removed, nothing else changed."),
});

export type TriageAnswer = z.infer<typeof triageSchema>;

export interface TriageVerdict {
  verdict: TriageAnswer["verdict"];
  reason: string;
  missing?: string;
  dropped?: string;
  buildable?: string;
}

/** A `cannot_build` with no `missing` and a `will_not_build` with no `reason` are downgraded to `build`. */
export function normalizeTriage(answer: TriageAnswer): TriageVerdict {
  const reason = answer.reason.trim();
  const missing = answer.missing.trim();
  const dropped = answer.dropped.trim();
  const buildable = answer.buildable.trim();

  const unsupported =
    (answer.verdict === "cannot_build" && missing.length === 0) ||
    (answer.verdict === "will_not_build" && reason.length === 0);

  const verdict = unsupported ? "build" : answer.verdict;

  return {
    verdict,
    reason,
    ...(verdict === "cannot_build" && missing.length > 0 ? { missing } : {}),
    // A partial yes requires both `dropped` and `buildable`; one alone is a half-answer, so the original is built.
    ...(verdict === "build" && dropped.length > 0 && buildable.length > 0
      ? { dropped, buildable }
      : {}),
  };
}

/** A partial yes stops the build: triage may propose dropping a clause, it may not decide for the streamer. */
export function triageReport(verdict: TriageVerdict): TriageReport | undefined {
  if (verdict.verdict === "cannot_build") {
    return { outcome: "cannot_build", reason: verdict.reason, missing: verdict.missing, overridable: true };
  }
  if (verdict.verdict === "will_not_build") {
    return { outcome: "will_not_build", reason: verdict.reason, overridable: false };
  }
  if (verdict.dropped !== undefined && verdict.buildable !== undefined) {
    return {
      outcome: "partial",
      reason: verdict.reason,
      dropped: verdict.dropped,
      buildable: verdict.buildable,
      overridable: true,
    };
  }
  return undefined;
}

export const scenariosSchema = z.object({
  scenarios: z
    .array(
      z.object({
        text: z
          .string()
          .describe("One sentence of observable behaviour, in the streamer's own language."),
        outward: z
          .boolean()
          .describe(
            "True only if this sentence has the goof posting in the streamer's chat under their own account."
          ),
      })
    )
    .describe("About five sentences describing what this goof will do."),
});

export function normalizeScenarios(list: { text: string; outward: boolean }[]): Scenario[] {
  const seen = new Set<string>();
  const kept: Scenario[] = [];

  for (const scenario of list) {
    const text = scenario.text.trim();
    const key = text.toLowerCase();
    if (text.length === 0 || seen.has(key)) continue;
    seen.add(key);
    kept.push({ text, outward: scenario.outward === true });
    if (kept.length === MAX_SCENARIOS) break;
  }

  return kept;
}

export const scenarioTriageSchema = z.object({
  problems: z
    .array(
      z.object({
        index: z.number().int().describe("The number of the sentence this is about."),
        verdict: z
          .enum(["cannot_build", "will_not_build"])
          .describe(
            "cannot_build: it needs something the platform does not have. will_not_build: it" +
              " asks for content Twitch's Terms of Service prohibits."
          ),
        reason: z
          .string()
          .describe("One sentence addressed to the streamer, about this sentence of theirs."),
        missing: z
          .string()
          .describe("cannot_build only: the one capability the platform is missing."),
      })
    )
    .describe("Only the sentences that are a problem. Empty when they are all fine."),
  outward: z
    .array(z.number().int())
    .describe(
      "The numbers of the judged sentences that have the goof posting in the streamer's own chat."
    ),
});

export interface ScenarioTriage {
  /** Verdicts to land on individual sentences. Everything not named here is accepted. */
  problems: ScenarioProblem[];
  /** The judged sentences, with `outward` recomputed from what they now say. */
  reclassified: Map<number, boolean>;
  /** Set when a sentence was refused on policy grounds, which ends the run rather than parking a line. */
  refusal?: string;
}

/** Verdicts on sentences nobody submitted for judgement are dropped; an index naming no sentence is dropped, not clamped. */
export function normalizeScenarioTriage(
  answer: z.infer<typeof scenarioTriageSchema>,
  scenarios: Scenario[],
  changed: number[]
): ScenarioTriage {
  const kept: ScenarioProblem[] = [];
  let refusal: string | undefined;

  // Every judged sentence gets an answer, so one the model did not name as outward is recorded
  // as not outward rather than left holding a flag its text no longer earns.
  const reclassified = new Map<number, boolean>(
    changed
      .filter((index) => index >= 0 && index < scenarios.length)
      .map((index) => [index, answer.outward.includes(index)])
  );

  for (const problem of answer.problems) {
    const reason = problem.reason.trim();
    const missing = problem.missing.trim();

    if (!Number.isInteger(problem.index)) continue;
    if (problem.index < 0 || problem.index >= scenarios.length) continue;
    if (!changed.includes(problem.index)) continue;

    if (problem.verdict === "will_not_build") {
      // First one wins, and it ends the run — there is nothing to add by collecting the rest.
      if (reason.length > 0) refusal ??= reason;
      continue;
    }

    if (missing.length === 0) continue;
    kept.push({ index: problem.index, reason, missing });
  }

  return {
    problems: refusal === undefined ? kept : [],
    reclassified,
    ...(refusal ? { refusal } : {}),
  };
}

export const testsSchema = z.object({
  tests: z.string().describe(`The contents of ${BUNDLE_TEST}.`),
});

/** `tests` is deliberately absent from the bundle schema: acceptance criteria come from an earlier call, so a failing round cannot weaken them. */
export const bundleSchema = z.object({
  name: z.string().describe("A short name for this goof, in the streamer's own terms."),
  summary: z.string().describe("One sentence describing what it does, for the streamer."),
  state: z.string().describe(`The contents of ${BUNDLE_STATE}.`),
  controls: z.string().describe(`The contents of ${BUNDLE_CONTROLS}.`),
  logic: z.string().describe(`The contents of ${BUNDLE_ENTRY}.`),
  capabilities: z.string().describe(`The contents of ${BUNDLE_CAPABILITIES}.`),
  view: z
    .string()
    .describe(`The contents of ${BUNDLE_VIEW}, or an empty string for a goof with no overlay.`),
  caveats: z
    .array(z.string())
    .describe(
      "Anything the request asked for that this bundle does not actually do, said the way you" +
        " would say it to the streamer. Empty only when every part of the request is fully met."
    ),
});

export type BundleAnswer = z.infer<typeof bundleSchema>;

export const changelogSchema = z.object({
  lines: z.array(z.string()).describe("One to three plain sentences: what the goof does differently now."),
});

/** What a played set's symbols look like when their own names cannot be drawn. */
export const iconShapesSchema = z.object({
  shapes: z.array(
    z.object({
      symbol: z.string().describe("The goof's own word for the symbol, one word."),
      shown: z.string().describe("One lowercase noun naming the physical thing a viewer sees a player show."),
    })
  ),
});

/** The icon stage's answer: the objects the goof is about, most important first. */
export const iconKeywordsSchema = z.object({
  subject: z
    .string()
    .default("")
    .describe("One lowercase word: the physical object that stands for the whole goof in a picture."),
  played: z
    .boolean()
    .default(false)
    .describe("True if the goof is decided by a small set of interchangeable symbols, each beating one and losing to one."),
  members: z
    .array(
      z.object({
        member: z.string().describe("The goof's own name for this symbol, one word."),
        shown: z.string().describe("One lowercase word for the visible object or hand shape a viewer sees standing for it."),
      })
    )
    .default([])
    .describe("The symbols in order, or empty."),
  keywords: z
    .array(z.string())
    .describe("Up to 20 lowercase object names, most important first: chess knight, robot, padlock."),
});

export function stripFence(source: string): string {
  const fenced = /^\s*```(?:[a-zA-Z]*)\n([\s\S]*?)\n?```\s*$/.exec(source);
  return (fenced ? fenced[1] : source).trim();
}

export function normalizeCaveats(caveats: string[]): string[] {
  return caveats.map((line) => line.trim()).filter((line) => line.length > 0);
}

export function normalizeChangelog(lines: string[]): string[] {
  return lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, MAX_CHANGELOG_LINES);
}

/** The answer plus the injected test file, as the files a bundle is made of. */
export function bundleAnswerToFiles(answer: BundleAnswer, tests: string): BundleFiles {
  const files: BundleFiles = {
    [BUNDLE_STATE]: stripFence(answer.state),
    [BUNDLE_CONTROLS]: stripFence(answer.controls),
    [BUNDLE_ENTRY]: stripFence(answer.logic),
    [BUNDLE_CAPABILITIES]: stripFence(answer.capabilities),
  };
  const view = stripFence(answer.view);
  // An empty string means "no overlay", which is a legitimate goof. Writing the file anyway
  // would give the host an empty module to mount and the streamer a blank browser source.
  if (view.length > 0) files[BUNDLE_VIEW] = view;
  // Put back exactly as it was handed in. This is the only way this file can reach a bundle.
  if (tests.trim().length > 0) files[BUNDLE_TEST] = tests.trim();
  return files;
}

/** Matching is a whitespace-insensitive substring search, not a parse, so a name split across source lines still matches. */
export function missingScenarioCases(tests: string, scenarios: Scenario[]): Scenario[] {
  const flattened = flatten(tests);
  return scenarios.filter((scenario) => !flattened.includes(flatten(scenario.text)));
}

function flatten(source: string): string {
  return source.replace(/\s+/g, " ").trim();
}

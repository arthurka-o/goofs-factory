/**
 * What the harness offers: a fresh build, a chat session over an existing bundle, and the
 * changelog for a version a chat turn wrote. Nothing here knows about HTTP, storage or jobs.
 */
import type { PlatformId } from "@goofs/goof-sdk";
import type {
  ChatTurn,
  Problem,
  Scenario,
  ScenarioProblem,
  SubmittedScenario,
  TriageReport,
  Usage,
} from "@goofs/types";
import type { BundleFiles, Emit, Model, RunTests, WorkedExample } from "./ports";
import type { IconPalette } from "./palette";
import type { IconPlan, IconStock } from "./stock";

export interface HarnessDeps {
  model: Model;
  runTests: RunTests;
  example: WorkedExample;
}

/**
 * A `stuck` result means the last two rounds returned identical problems: a test no bundle could satisfy, not a wording issue.
 * `stuck` carries no `failingScenarios`.
 */
export type BuildResult =
  /** Triage said no, or said yes to a narrower description. `report.overridable` is the way past. */
  | { outcome: "blocked"; report: TriageReport }
  /** The draft is ready for the streamer to approve. `problems` is set when their edits were re-judged. */
  | { outcome: "scenarios"; scenarios: Scenario[]; problems?: ScenarioProblem[] }
  | {
      outcome: "built";
      files: BundleFiles;
      name: string;
      summary: string;
      caveats: string[];
      scenarios: Scenario[];
      usage: Usage;
    }
  | {
      outcome: "failed";
      files: BundleFiles;
      scenarios: Scenario[];
      problems: Problem[];
      stuck: boolean;
      failingScenarios: string[];
      usage: Usage;
    };

export interface BuildInput {
  description: string;
  platforms: PlatformId[];
  /** The approved sentences. Without them the build stops after drafting. */
  scenarios?: SubmittedScenario[];
  /** "Build it anyway": skip the description gate. */
  override?: boolean;
  signal: AbortSignal;
  emit: Emit;
}

export interface SessionInput {
  files: BundleFiles;
  description: string;
  platforms: PlatformId[];
  scenarios: Scenario[];
  /** The visible chat so far, oldest first. A session starts cold: files, sentences, and this. */
  history?: ChatTurn[];
  /** False while repairing a fresh build, so a failing test cannot be talked out of its assertion. */
  testsEditable: boolean;
  /** "Do it anyway": answers a refusal and nothing else — the gate still runs; only its refusal is ignored. */
  override?: boolean;
  signal: AbortSignal;
  emit: Emit;
}

export type TurnResult =
  | {
      outcome: "ok";
      /** False when the turn was an answer rather than a change: nothing to store, no new version. */
      changed: boolean;
      files: BundleFiles;
      /** The approved sentences after this turn — the message is appended when files changed. */
      scenarios: Scenario[];
      reply: string;
      usage: Usage;
    }
  | {
      outcome: "refused";
      reason: string;
      /** Whether "do it anyway" is offered: true for a missing capability, false for a policy refusal. */
      overridable: boolean;
      /** What the platform has no way to do, when that is what is wrong with the message. */
      missing?: string;
      /** What the gate cost. A refusal is a billed call like any other. */
      usage: Usage;
    }
  | {
      outcome: "failed";
      files: BundleFiles;
      problems: Problem[];
      stuck: boolean;
      failingScenarios: string[];
      reply: string;
      usage: Usage;
    };

export interface Session {
  say(text: string): Promise<TurnResult>;
  files(): BundleFiles;
}

export interface ChangelogInput {
  scenarios: Scenario[];
  /** The streamer's message, verbatim. */
  feedback: string;
  /** What the model said it did. */
  reply: string;
  signal: AbortSignal;
  emit: Emit;
}

export interface IconInput {
  /** The goof's short name, for the prompt. */
  name: string;
  /** The streamer's own words, as the goof was asked for. */
  description: string;
  /** The approved sentences: the most specific thing known about what the goof does. */
  scenarios: Scenario[];
  /** The brand colours, read from the app's stylesheet so the icon cannot drift from it. */
  palette: IconPalette;
  /** Everything the agent may draw with, and how to reach it. */
  stock: IconStock;
  signal: AbortSignal;
  emit: Emit;
}

export interface IconResult {
  /** The picture in three to six words. */
  idea: string;
  /** The objects the stage named, most important first. Kept so a choice can be explained. */
  keywords: string[];
  /** One complete `<svg viewBox="0 0 512 512">` element in the brand palette. */
  svg: string;
  /** One sentence for a screen reader. */
  alt: string;
  /** The glyphs and placement, so a caller can see which objects the mark is made of. */
  plan: IconPlan;
  usage: Usage;
}

export interface Harness {
  /** A fresh build. With no scenarios it stops after drafting them; with scenarios it builds. */
  build(input: BuildInput): Promise<BuildResult>;
  /** A chat session over an existing bundle. */
  open(input: SessionInput): Session;
  /** The plain-language note for a version a chat turn wrote. */
  changelog(input: ChangelogInput): Promise<{ lines: string[]; usage: Usage }>;
  /** The goof's icon: one flat mark in the family, drawn from what the goof is and does. */
  icon(input: IconInput): Promise<IconResult>;
}

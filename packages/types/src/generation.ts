/**
 * The wire vocabulary of a generation run: what the runtime writes, what the web renders.
 *
 * Deliberately new names (`RunJob`, `RunEvent`, `Problem`, `Usage`, `ChatTurn`) rather than the
 * `Generation*` set in `index.ts`. This file lands beside the old one so the runtime and the web
 * can be rewritten against it in parallel, and the old vocabulary is deleted in the same commit
 * that deletes the code that used it.
 */
import type { PlatformId } from "@goofs/goof-sdk";
import type { Scenario, ScenarioProblem, TriageReport } from "./index";

/**
 * Something wrong with a bundle. `file` is bundle-relative (`""` for the bundle as a whole) and
 * `line` is 1-based (0 for a problem about a file rather than a line in it) — the same shape the
 * repair loop has always fed back, because a problem the model cannot locate is a problem it
 * rewrites the file to avoid.
 */
export interface Problem {
  file: string;
  line: number;
  message: string;
}

/** What one model call cost, as the vendor counted it. The optional fields are subsets, never additions. */
export interface Usage {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  latencyMs?: number;
}

/** Every one-shot stage the harness can run. */
export type StageName =
  | "triage"
  | "scenarios"
  | "triage-scenarios"
  | "tests"
  | "bundle"
  | "changelog";

/**
 * One append-only stream per run. The runtime writes each event as a row; the web renders the
 * list. Nothing infers what happened from tool names, row order or job fields.
 */
export type RunEvent =
  | {
      kind: "stage";
      stage: StageName;
      status: "started" | "ok" | "failed" | "refused" | "skipped";
      usage?: Usage;
      /** Anything a stage has to say that its status does not, in a sentence. */
      note?: string;
    }
  | { kind: "turn"; turn: number; status: "started" | "ok" | "failed"; usage?: Usage }
  /** Two rows per tool invocation: the call before it runs, the result after. */
  | { kind: "tool"; turn: number; name: string; phase: "call"; args?: unknown }
  | {
      kind: "tool";
      turn: number;
      name: string;
      phase: "result";
      ok: boolean;
      result?: string;
      error?: string;
      ms: number;
    }
  | { kind: "message"; role: "streamer" | "model"; text: string }
  | { kind: "problems"; source: "checks" | "tests"; problems: Problem[] }
  | { kind: "retry"; stage: StageName | "patch"; reason: string; usage?: Usage };

/** One visible line of a chat session. Tool calls are not part of it. */
export interface ChatTurn {
  role: "streamer" | "model";
  text: string;
  at: number;
}

export type RunJobStatus = "running" | "scenarios" | "blocked" | "done" | "failed";

/**
 * A generation in flight, as the screens see it.
 *
 * `kind: "build"` is a fresh goof (which may stop at `scenarios` for the streamer to approve, or
 * at `blocked` on a triage verdict). `kind: "chat"` is one message against an existing instance.
 * What it is doing *right now* is not here: it is the last event of the run.
 */
export interface RunJob {
  id: string;
  kind: "build" | "chat";
  status: RunJobStatus;
  /** The chat job's instance. Build jobs carry theirs in `result`. */
  instanceId?: string;
  startedAt: number;
  finishedAt?: number;
  /** The streamer's own words, kept so a failed screen can offer them back for editing. */
  description: string;
  platforms: PlatformId[];
  /** Set on a job that stopped for the streamer to approve, and on the build started from them. */
  scenarios?: Scenario[];
  /** Sentences the second triage pass would not accept. */
  scenarioProblems?: ScenarioProblem[];
  /** Set when triage did not wave the description straight through. */
  triage?: TriageReport;
  /** The streamer answered a refusal with "build it anyway". */
  overridden?: boolean;
  result?: {
    definitionId: string;
    instanceId?: string;
    /** The version a chat turn wrote. Absent on a build, which writes version 1. */
    version?: number;
    name?: string;
    summary?: string;
    changelog?: string[];
  };
  error?: string;
  problems?: Problem[];
  /** Approved sentences whose own test case failed, so a give-up screen can point at the sentence. */
  failingScenarios?: string[];
  /** What the model admitted it did not build. */
  caveats?: string[];
}

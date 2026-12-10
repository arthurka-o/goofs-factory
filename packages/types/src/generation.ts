import type { PickedId } from "@goofs/goof-sdk";

export interface Scenario {
  text: string;
  /**
   * `outward` marks a sentence where the goof acts as the streamer, posting in their channel.
   * A bundle that calls a function which acts in public with no outward scenario is a
   * validation error.
   */
  outward: boolean;
}

/** Verdicts are per sentence: one rejected sentence parks and the rest proceed. */
export interface ScenarioProblem {
  /** Index into the submitted list. */
  index: number;
  /** Addressed to the streamer, in the same voice as `TriageReport.reason`. */
  reason: string;
  /** What the platform has no way to do, when that is what is wrong with the sentence. */
  missing?: string;
}

/**
 * `cannot_build` = the request needs something the platform cannot reach, `will_not_build` = a decision,
 * `partial` = one impossible clause, preferred; a refusal must not read as a roadmap item.
 */
export type TriageOutcome = "cannot_build" | "will_not_build" | "partial";

export interface TriageReport {
  outcome: TriageOutcome;
  /** Addressed to the streamer. For a refusal it is the entire message they get. */
  reason: string;
  /** `cannot_build`: what the platform has no way to do, in plain words. */
  missing?: string;
  /** `partial`: the clause set aside, and the description that would be built instead. */
  dropped?: string;
  buildable?: string;
  /** Only sentences the streamer wrote or changed are re-judged; a rejected sentence resubmitted untouched is marked unedited and therefore built. */
  overridable: boolean;
}

/** `file` is bundle-relative (`""` for the whole bundle); `line` is 1-based, 0 for a file-level problem. */
export interface SubmittedScenario extends Scenario {
  edited: boolean;
}

/* Optional token fields are subsets of the totals, never additions. */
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
  | "icon"
  | "changelog";

/** What a stage or a turn was doing when it stopped. `cancelled` is the streamer pressing Stop. */
export type RunStatus = "started" | "ok" | "failed" | "refused" | "skipped" | "cancelled";

/**
 * One append-only stream per run. The runtime writes each event as a row; the web renders the
 * list. Nothing infers what happened from tool names, row order or job fields.
 */
export type RunEvent =
  | { kind: "stage"; stage: StageName; status: RunStatus; usage?: Usage; note?: string }
  | { kind: "turn"; turn: number; status: RunStatus; usage?: Usage }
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
  | { kind: "retry"; stage: StageName | "patch"; reason: string; usage?: Usage }
  /** `text` is the model's raw answer, verbatim and possibly empty; an empty `text` is itself the signal. */
  | {
      kind: "error";
      stage: StageName | "patch";
      message: string;
      text?: string;
      usage?: Usage;
    };

/** One visible line of a chat session. Tool calls are not part of it. */
export interface ChatTurn {
  role: "streamer" | "model";
  text: string;
  at: number;
}

export type RunJobStatus = "running" | "scenarios" | "blocked" | "done" | "failed" | "cancelled";

/**
 * Written once at completion and never changed; new terminal states are new strings, not migrations.
 * `drafted` is terminal: the streamer approval pause lives in the browser.
 */
export type RunOutcome =
  | "built"
  /** A chat turn wrote version N+1 into a definition that already existed. */
  | "revised"
  /** A chat turn answered and changed nothing: no version, no changelog. */
  | "answered"
  /** The run handed sentences to the screen and stopped. */
  | "drafted"
  | "refused"
  | "failed-nonconvergent"
  /** Two rounds came back with the identical problems: a test no bundle could satisfy. */
  | "failed-stuck"
  /** The checks passed and the real loader disagreed with them. */
  | "failed-compile"
  | "failed-error"
  /** The streamer pressed Stop. Nothing went wrong. */
  | "cancelled";

/** What the run is doing right now is not in `status`; it is the run's last event. */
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
  picked: PickedId[];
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
  /** The last two rounds came back with the identical problems: a test no bundle could satisfy. */
  stuck?: boolean;
  /** Empty on a stuck run: the cause is a test no bundle could satisfy, so rewording the sentence will not help. */
  failingScenarios?: string[];
  /** What the model admitted it did not build. */
  caveats?: string[];
}

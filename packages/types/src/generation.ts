/**
 * The wire vocabulary of a generation run: what the runtime writes, what the web renders.
 *
 * Deliberately new names (`RunJob`, `RunEvent`, `Problem`, `Usage`, `ChatTurn`) rather than the
 * `Generation*` set in `index.ts`. This file lands beside the old one so the runtime and the web
 * can be rewritten against it in parallel, and the old vocabulary is deleted in the same commit
 * that deletes the code that used it.
 *
 * The sentence types live here rather than in `index.ts` because a run is the thing that
 * produces and consumes them, and because `index.ts` is being deleted around them.
 */
import type { PlatformId } from "@goofs/goof-sdk";

/* --------------------------------------------------------------------------------------- */
/* Sentences and verdicts                                                                     */
/* --------------------------------------------------------------------------------------- */

/**
 * One sentence of what the goof will do, in the streamer's language, before any code exists.
 *
 * The unit of the scenario-review step: a model that misread the description writes tests
 * encoding the misreading, code that passes them, and reports success — green suite, wrong
 * goof. Five sentences in front of a person catches that in seconds, and catches it *before*
 * code exists to freeze it.
 *
 * `text` is what the streamer reads and edits, and it becomes the name of the test case that
 * asserts it, so a failure reports as "Rerolling before anyone has joined does nothing" rather
 * than as an assertion diff.
 */
export interface Scenario {
  text: string;
  /**
   * Whether this sentence describes the goof acting **under the streamer's identity** —
   * posting in their channel, where viewers cannot tell it from something they typed.
   *
   * A flag rather than a matter of the model's taste, because the one near miss this flow has
   * had was exactly this: spotlight announced every pick in the channel, nobody noticed until
   * its streamer asked why it was talking for them, and the missing scenario was the only one
   * where the goof acted outward. With this, a bundle that declares `chat:send` against a
   * scenario set with nothing outward in it is a validation problem rather than a surprise on
   * a live channel.
   */
  outward: boolean;
}

/**
 * A sentence the streamer wrote that triage will not accept, and why — carried per sentence
 * rather than for the set, because a verdict lands **inline on the offending sentence**: that
 * one parks, the rest proceed. Losing one scenario should not lose the goof.
 */
export interface ScenarioProblem {
  /** Index into the submitted list. */
  index: number;
  /** Addressed to the streamer, in the same voice as `TriageReport.reason`. */
  reason: string;
  /** What the platform has no way to do, when that is what is wrong with the sentence. */
  missing?: string;
}

/**
 * Three outcomes and not two, because *we cannot* and *we will not* have to read differently:
 * one is a missing capability that might arrive, the other is a decision. Blurring them turns
 * a refusal into a perceived roadmap item. `partial` is the third, and the one triage is meant
 * to prefer — one impossible clause on an otherwise ordinary goof.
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
  /**
   * Whether "build it anyway" is offered. True for a missing capability — triage is a filter
   * and a wrong no is the expensive mistake, so the streamer keeps the last word. False for a
   * policy refusal, where an override the streamer controls is not a policy.
   */
  overridable: boolean;
}

/**
 * A scenario on its way back from the review screen.
 *
 * `edited` is what scopes the second triage pass: only sentences the streamer wrote or changed
 * are re-judged, because an untouched draft came from a description that has already been
 * through the gate. It is also, deliberately, the way past a wrong no: a sentence triage set
 * aside comes back flagged, and resubmitting it untouched marks it unedited, which is not
 * re-judged and is therefore built.
 */
export interface SubmittedScenario extends Scenario {
  edited: boolean;
}

/* --------------------------------------------------------------------------------------- */
/* Problems, usage, events                                                                     */
/* --------------------------------------------------------------------------------------- */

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
  /**
   * A call that was billed and produced nothing usable. `text` is the model's raw answer,
   * verbatim and possibly empty — an empty text is itself the signal (the output cap emptied the
   * response mid-stream) and it is the only evidence of *why* a prompt is failing.
   */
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

/* --------------------------------------------------------------------------------------- */
/* The job                                                                                    */
/* --------------------------------------------------------------------------------------- */

export type RunJobStatus = "running" | "scenarios" | "blocked" | "done" | "failed" | "cancelled";

/**
 * How a run ended, written once when it finishes and never changed. Open vocabulary at the
 * column — a new terminal state is a new string here rather than a migration.
 *
 * `drafted` is terminal because the pause for the streamer to approve sentences lives in the
 * browser: a job holding a human stall would be lost by every restart, sentences and all.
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
  /** The last two rounds came back with the identical problems: a test no bundle could satisfy. */
  stuck?: boolean;
  /**
   * Approved sentences whose own test case failed, so a give-up screen can point at the
   * sentence. Empty on a stuck run: the cause there is a test no bundle could satisfy, and
   * telling the streamer to reword their sentence sends them chasing a defect that survives
   * the reword unchanged.
   */
  failingScenarios?: string[];
  /** What the model admitted it did not build. */
  caveats?: string[];
}

import type {
  GenerationPhase,
  GenerationTimelineView,
  RoundView,
  Scenario,
  ScenarioProblem,
  ToolEventPayload,
  ToolEventView,
  ToolStepView,
} from "@goofs/types";

/**
 * Turns the generation log's tool rows into the steps the timeline renders.
 *
 * A pure projection with no React in it, on purpose: pairing two row kinds positionally is the
 * kind of logic that reads as obvious and is not, and "obvious" is exactly what stops anyone
 * writing the cases that pin it down.
 */

/**
 * The view for the review step — the streamer reading drafted sentences before anything is
 * built.
 *
 * Separate from {@link useTimelineView}'s job-shaped projection because this one has no job
 * behind it in the rework case: a failed run re-enters here carrying only the sentences that
 * failed, with no rounds and no tool rows to show. Same surface either way, which is the point
 * — the streamer does not get a different screen because the sentences came back marked
 * rather than fresh.
 *
 * `edited` starts false on every row on purpose. It is what scopes the second triage pass: a
 * sentence nobody changed came from a description that already passed the gate, and re-checking
 * it costs a call and can only produce the same answer.
 */
/**
 * The preface phases, in the order they happen. A run already drafting has finished
 * triaging, which is what lets a pending row be derived from one phase name instead of
 * tracking two booleans.
 *
 * `specifying` is not in here, and that is the point: the acceptance-test call is real work
 * the platform does, and it is not something a streamer is watching for. See
 * `TimelinePreface`.
 */
const PREFACE_ORDER = ["triaging", "drafting"] as const;

export type PrefacePhase = (typeof PREFACE_ORDER)[number];

export type PrefaceRowState = "pending" | "active" | "done";

/** The preface phase a `GenerationPhase` belongs to. Everything else has no preface row. */
function prefaceOf(phase: GenerationPhase): PrefacePhase | undefined {
  return phase === "triaging" || phase === "drafting" ? phase : undefined;
}

/** A run the machine is still driving. Everything else is finished or waiting on a person. */
function isWorking(timeline: GenerationTimelineView): boolean {
  return timeline.status === "running" || timeline.status === "blocked";
}

/** The result a finished preface phase leaves behind, if it has one. */
function resultOf(
  phase: PrefacePhase,
  timeline: GenerationTimelineView
): { durationMs: number } | undefined {
  if (phase === "triaging") return timeline.preface.triage;
  return timeline.preface.drafting;
}

/**
 * Whether this run has a preface at all. A revision has neither triage nor drafting — it
 * edits a bundle that already exists — and showing two placeholder rows for work that was
 * never going to happen is worse than showing nothing.
 */
export function showPreface(timeline: GenerationTimelineView): boolean {
  if (resultOf("triaging", timeline) !== undefined) return true;
  if (resultOf("drafting", timeline) !== undefined) return true;
  return timeline.activePhase === "triaging" || timeline.activePhase === "drafting";
}

/**
 * Whether a preface phase is still to come, happening now, or behind us.
 *
 * **A result beats the phase name, and that ordering is the whole fix.** `activePhase` is
 * the run's current phase, and approving an *edited* sentence sends it back to `"triaging"`
 * for the second pass — the same name the first one used. So a log that trusted the name
 * put a spinner on triage and greyed "Worked out what it would do" back out to a
 * placeholder, on the step the streamer had just confirmed and was about to pay for.
 *
 * The result in `preface` is the authoritative signal that a phase finished. A phase that
 * has one is done, whatever the run is doing now.
 *
 * **A run that is not working shows every phase as done.** It has nothing in flight — the
 * job finished, or it is sitting on the review screen waiting for a click — and a stopped
 * run must not keep a spinner going on the step where it is waiting for a person.
 */
export function prefaceState(
  phase: PrefacePhase,
  timeline: GenerationTimelineView
): PrefaceRowState {
  if (!isWorking(timeline)) return "done";
  if (resultOf(phase, timeline) !== undefined) return "done";

  const current = timeline.activePhase ? prefaceOf(timeline.activePhase) : undefined;
  if (current === undefined) return "pending";

  const at = PREFACE_ORDER.indexOf(current);
  const target = PREFACE_ORDER.indexOf(phase);
  if (target < at) return "done";
  if (target === at) return "active";
  return "pending";
}

/**
 * Whether the run is on a repair round, as opposed to still in its pre-bundle phases.
 *
 * This is what gates the in-flight "Writing the bundle" section. Showing it during triage is
 * what made the preface look like it appeared from nowhere: the streamer watched a round for
 * a minute and then the finished preface rows landed above it at once.
 *
 * True when the phase is a bundle phase, **or** when there is no phase to go on — an older
 * runtime, or a run whose phase has already been reported as over. Guessing "not yet" there
 * would leave a stuck run showing preface rows forever, and a run that has plainly started
 * writing is not a run that needs its preface hidden.
 */
export function hasReachedBundle(timeline: GenerationTimelineView): boolean {
  if (timeline.preface.drafting !== undefined) return true;
  if (!isWorking(timeline)) return true;
  if (timeline.activePhase === undefined) return true;
  return prefaceOf(timeline.activePhase) === undefined;
}

/**
 * What the run calls the round it is on, in the streamer's words.
 *
 * Every one of these is a `GenerationPhase` the repair loop already reports. Round 1 says
 * "Writing the bundle", every round after it says "Fixing it", and then the loop narrates
 * itself through checking and running the tests — so the streamer is told what is happening
 * rather than left watching one static label for a minute.
 */
export function roundPhaseLabel(phase: GenerationPhase | undefined, round: number): string {
  switch (phase) {
    case "writing":
      return "Writing the bundle";
    case "revising":
      return "Reworking the bundle";
    case "fixing":
      return round > 1 ? `Fixing it (round ${round})` : "Fixing it";
    case "checking":
      return "Checking it builds";
    case "testing":
      return "Running its tests";
    case "compiling":
      return "Putting it on the overlay";
    default:
      return "Working on it";
  }
}

/**
 * The round the run is on but has not finished, if there is one.
 *
 * **`rounds.length` is the wrong test**, and it was the bug: once round 1 completed it was in
 * `rounds`, so the in-flight row disappeared, and round 2 had no representation at all until
 * round 2 finished. The header said "Round 2 of 3" above a list that stopped at round 1, which
 * read as the run having stalled.
 *
 * The right test is whether the round the run is on has a completed entry yet. That is
 * `activeRound > rounds.length`, and it is true for the whole of a round rather than only
 * before the first one.
 *
 * `activeRound` missing means an older runtime or a poll between phases. Answering false
 * there is the safe direction: a missing row is a gap, a spurious one is a lie.
 */
export function inFlightRound(timeline: GenerationTimelineView): number | undefined {
  if (!isWorking(timeline)) return undefined;
  if (timeline.activeRound === undefined) return undefined;
  if (!hasReachedBundle(timeline)) return undefined;
  if (timeline.activeRound <= timeline.rounds.length) return undefined;
  return timeline.activeRound;
}

/**
 * How a round ended, from what the poll actually carries.
 *
 * **The wire shape is two facts, not six.** A round knows whether it had problems and
 * whether anything came after it. Everything finer — type error versus compile error versus
 * test failure — would have to be inferred from the problem strings, so the vocabulary stops
 * at what can be known honestly.
 *
 * The case this exists for: a round with problems that a later round fixed is `repaired`, not
 * `answered`. That is the **normal** outcome of a repair loop — nearly every successful
 * generation has one — and the first version of this returned `answered` for it, which put
 * the calmest word in the vocabulary on the one section with its problems listed underneath.
 *
 * `stuck` is only for the last round of a run that failed. A run still going is not stuck, it
 * is in progress, and a spinner on a round that is actively being fixed is its own lie.
 */
export function roundTermination(input: {
  problemCount: number;
  isLast: boolean;
  status: GenerationTimelineView["status"];
}): RoundView["terminated"] {
  if (input.problemCount === 0) return "answered";
  if (input.status === "running") return "answered";
  if (input.isLast && input.status === "failed") return "stuck";
  return "repaired";
}

export function buildReviewView(input: {
  jobId: string;
  description: string;
  scenarios: Scenario[];
  problems: ScenarioProblem[];
  /** Real token counts when known; the header shows a duration next to them. */
  totalDurationMs?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
}): GenerationTimelineView {
  return {
    jobId: input.jobId,
    description: input.description,
    status: "scenarios",
    preface: {
      triage: { verdict: "build", durationMs: 0 },
      drafting: { scenarios: input.scenarios.length, durationMs: 0 },
    },
    rounds: [],
    draft: {
      rows: input.scenarios.map((scenario) => ({ ...scenario, edited: false })),
      problems: input.problems,
    },
    totalDurationMs: input.totalDurationMs ?? 0,
    totalInputTokens: input.totalInputTokens ?? 0,
    totalOutputTokens: input.totalOutputTokens ?? 0,
  };
}

/**
 * Pairs the log's call/result rows into one step per tool invocation, for one round.
 *
 * **A step appears on the call row, not the result.** A view polled every couple of seconds
 * should show "read `chat.onMessage`" the moment the model asks for it — the streamer is
 * watching what the model is doing, not what came back, and holding the row until the result
 * would leave a lookup looking like nothing happened. The fields only a result carries (`ok`,
 * `error`, `durationMs`) fill in when it lands.
 *
 * **A batch is paired positionally.** The call row carries the model's own `{ names: [...] }`
 * and the log then writes one result row per name in that order, so the i-th result belongs to
 * the i-th name. Nothing downstream records the pairing itself, which is why this is a comment
 * and not a field — a reordering of the fan-out would silently mislabel every name in a batch.
 */
export function buildSteps(events: ToolEventView[], round: number): ToolStepView[] {
  const steps: ToolStepView[] = [];
  /** The step still waiting for its result, if any. */
  let open: ToolStepView | undefined;
  /** How many result rows the open call is owed — 1, or the length of a batch. */
  let expected = 1;
  let seen = 0;

  for (const row of events) {
    if (row.round !== round) continue;

    if (row.kind === "tool-call") {
      const names = batchNamesOf(row.payload);
      expected = names === undefined ? 1 : names.length;
      seen = 0;
      open = stepFromCall(row.payload, names);
      steps.push(open);
      continue;
    }

    // A result with no call ahead of it is a log written by something other than the loop.
    // Skipping it is right: there is nothing to hang `ok: false` on, and inventing an empty
    // row would put a step on the timeline that the model never took.
    if (open === undefined) continue;

    const result = row.payload;
    open.ok = result.ok;
    if (result.durationMs !== undefined) open.durationMs = result.durationMs;
    if (result.error !== undefined) open.error = result.error;

    const item = open.batchItems?.[seen];
    if (item !== undefined) {
      item.ok = result.ok;
      if (result.error !== undefined) item.error = result.error;
    }

    seen += 1;
    if (seen >= expected) open = undefined;
  }

  return steps;
}

/**
 * The step as the call row describes it.
 *
 * A batch's own row says how many names rather than which — the streamer does not need to
 * count look-ups, and the count is what the "show names" toggle hangs off. The names are one
 * click away in `batchItems`.
 *
 * `submit_answer`'s summary is the file count, not the goof's name: the payload is the bundle
 * schema's own object, and the name the run is stored under is decided after the answer comes
 * back. Inventing a label here would put a name on screen that the run might not use.
 */
function stepFromCall(
  payload: ToolEventPayload,
  names: string[] | undefined
): ToolStepView {
  if (payload.name === "submit_answer") {
    return {
      kind: "submit_answer",
      what: `${fileCountOf(payload.args)} files`,
      ok: payload.ok,
      t: payload.t,
    };
  }
  return {
    kind: "lookup",
    what:
      names === undefined
        ? singleNameOf(payload.args)
        : `${names.length} ${names.length === 1 ? "name" : "names"}`,
    ok: payload.ok,
    t: payload.t,
    // Present-but-pending: the results fill these in positionally as they land, and a poll
    // that catches a batch mid-flight shows them as not-yet-failed rather than absent.
    ...(names === undefined
      ? {}
      : {
          batchItems: names.map((name) => ({
            kind: "lookup" as const,
            what: name,
            ok: true,
            t: payload.t,
          })),
        }),
  };
}

/** The `{ names: [...] }` a batch call was made with, or `undefined` for a single lookup. */
function batchNamesOf(payload: ToolEventPayload): string[] | undefined {
  if (typeof payload.args !== "object" || payload.args === null) return undefined;
  const names = (payload.args as { names?: unknown }).names;
  if (!Array.isArray(names)) return undefined;
  const strings = names.filter((n): n is string => typeof n === "string");
  // A `names` that is not a list of strings is not the batch shape; treating it as one would
  // build a batch row out of nothing and wait forever for results that never match.
  return strings.length === names.length ? strings : undefined;
}

function singleNameOf(args: unknown): string {
  if (typeof args === "object" && args !== null) {
    const name = (args as { name?: unknown }).name;
    if (typeof name === "string" && name.length > 0) return name;
  }
  return "something";
}

/** How many files the answer carried. An empty answer is the model still thinking, not a zero. */
function fileCountOf(args: unknown): string {
  if (typeof args !== "object" || args === null) return "the";
  const files = Object.values(args).filter(
    (value) => typeof value === "string" && value.length > 0
  ).length;
  return files === 0 ? "the" : String(files);
}

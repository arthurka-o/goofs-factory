import type {
  GenerationTimelineView,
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

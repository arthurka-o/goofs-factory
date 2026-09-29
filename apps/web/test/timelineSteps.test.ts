import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type {
  GenerationTimelineView,
  Scenario,
  ScenarioProblem,
  ToolEventPayload,
  ToolEventView,
} from "@goofs/types";
import {
  buildReviewView,
  buildSteps,
  hasReachedBundle,
  inFlightRound,
  prefaceState,
  roundPhaseLabel,
  roundTermination,
  showPreface,
} from "../src/app/_home/timeline.steps";

/**
 * The pairing the timeline's rows depend on.
 *
 * Every case here is one way the projection can be wrong *and still look fine* — a step that
 * appears, has a label, and renders. A projection that dropped rows would fail the component's
 * typecheck; a projection that pairs them wrongly would ship and read as though it worked.
 */

function call(round: number, payload: ToolEventPayload): ToolEventView {
  return { kind: "tool-call", round, payload };
}

function result(round: number, payload: ToolEventPayload): ToolEventView {
  return { kind: "tool-result", round, payload };
}

describe("pairing the log's tool rows into steps", () => {
  test("a call and its result make one step, not two", () => {
    const steps = buildSteps(
      [
        call(1, { name: "lookup", args: { name: "chat.onMessage" }, t: 0, ok: true }),
        result(1, { name: "lookup", t: 12, ok: true, durationMs: 12, result: "onMessage(handler)" }),
      ],
      1
    );

    assert.equal(steps.length, 1);
    assert.equal(steps[0].kind, "lookup");
    assert.equal(steps[0].what, "chat.onMessage");
    assert.equal(steps[0].durationMs, 12);
    assert.equal(steps[0].ok, true);
  });

  /**
   * The one the live view is built around. A poll can land between the two rows, and if a step
   * only appeared with its result the streamer would watch a lookup sit there doing nothing for
   * two seconds while the model had already asked for it.
   */
  test("a call with no result yet is already a step", () => {
    const steps = buildSteps(
      [call(1, { name: "lookup", args: { name: "Stage" }, t: 0, ok: true })],
      1
    );

    assert.equal(steps.length, 1);
    assert.equal(steps[0].what, "Stage");
    assert.equal(steps[0].durationMs, undefined);
  });

  test("a failed tool marks the step and keeps the message", () => {
    const steps = buildSteps(
      [
        call(1, { name: "lookup", args: { name: "NoSuchThing" }, t: 0, ok: true }),
        result(1, { name: "lookup", t: 4, ok: false, durationMs: 4, error: "not found: NoSuchThing" }),
      ],
      1
    );

    assert.equal(steps[0].ok, false);
    assert.equal(steps[0].error, "not found: NoSuchThing");
    // Still named, because a failed lookup is still what the model tried to read.
    assert.equal(steps[0].what, "NoSuchThing");
  });

  test("a batch is one row carrying the count, with every name inside it", () => {
    const names = ["chat.onMessage", "ControlDescriptor", "Stage", "State"];
    const steps = buildSteps(
      [
        call(1, { name: "lookup", args: { names }, t: 0, ok: true }),
        result(1, { name: "lookup", t: 30, ok: true, durationMs: 30, result: "…" }),
        ...names.slice(1).map((n) =>
          result(1, {
            name: "lookup",
            t: 30,
            ok: n !== "State",
            durationMs: 30,
            result: "",
            batchSibling: true,
            batchOf: names[0],
            ...(n === "State" ? { error: "not found: State" } : {}),
          })
        ),
      ],
      1
    );

    assert.equal(steps.length, 1, "four names is one tool call, not four");
    assert.equal(steps[0].what, "4 names");
    assert.deepEqual(
      steps[0].batchItems?.map((i) => i.what),
      names
    );
  });

  /**
   * The positional coupling, stated as a case. A single `names` entry reads as a count of 1 and
   * one item; if the fan-out ever stopped writing a sibling per name, the last name would keep
   * its optimistic `ok` forever rather than showing up missing.
   */
  test("a batch result lands on the name it belongs to, by position", () => {
    const names = ["alpha", "beta"];
    const steps = buildSteps(
      [
        call(1, { name: "lookup", args: { names }, t: 0, ok: true }),
        result(1, { name: "lookup", t: 5, ok: true, durationMs: 5, result: "a" }),
        result(1, { name: "lookup", t: 5, ok: false, durationMs: 5, result: "", batchSibling: true, batchOf: "alpha", error: "no beta" }),
      ],
      1
    );

    assert.deepEqual(
      steps[0].batchItems?.map((i) => [i.what, i.ok]),
      [
        ["alpha", true],
        ["beta", false],
      ]
    );
    assert.equal(steps[0].ok, false, "the call as a whole failed");
  });

  test("a batch still in flight shows its names rather than nothing", () => {
    const steps = buildSteps(
      [
        call(1, { name: "lookup", args: { names: ["alpha", "beta", "gamma"] }, t: 0, ok: true }),
        result(1, { name: "lookup", t: 5, ok: true, durationMs: 5, result: "a" }),
      ],
      1
    );

    assert.equal(steps[0].what, "3 names");
    assert.equal(steps[0].batchItems?.length, 3);
    // The two that have not come back yet are pending, not passed.
    assert.deepEqual(
      steps[0].batchItems?.map((i) => i.ok),
      [true, true, true]
    );
  });

  /** `names: ["only"]` is a batch of one, and reads as a batch rather than a named lookup. */
  test("a one-name batch is a batch", () => {
    const steps = buildSteps(
      [
        call(1, { name: "lookup", args: { names: ["only"] }, t: 0, ok: true }),
        result(1, { name: "lookup", t: 1, ok: true, durationMs: 1, result: "x" }),
      ],
      1
    );

    assert.equal(steps[0].what, "1 name");
    assert.deepEqual(steps[0].batchItems?.map((i) => i.what), ["only"]);
  });

  test("submit_answer is a step of its own, summarised by file count", () => {
    const steps = buildSteps(
      [
        call(1, { name: "lookup", args: { name: "Stage" }, t: 0, ok: true }),
        result(1, { name: "lookup", t: 2, ok: true, durationMs: 2, result: "x" }),
        call(1, {
          name: "submit_answer",
          args: { logic: "a", state: "b", controls: "c", view: "d", tests: "e" },
          t: 900,
          ok: true,
        }),
        result(1, { name: "submit_answer", t: 900, ok: true, durationMs: 0, result: "" }),
      ],
      1
    );

    const answer = steps[1];
    assert.equal(answer.kind, "submit_answer");
    assert.equal(answer.what, "5 files");
    assert.equal(answer.t, 900);
  });

  /**
   * The row says which round, and the payload's `t` is milliseconds *since that round began* —
   * so grouping by `t` instead would interleave round 2's first step into round 1. Two rounds
   * both starting near zero is the ordinary case, not a contrived one.
   */
  test("rounds do not bleed into each other", () => {
    const events = [
      call(1, { name: "lookup", args: { name: "round-one" }, t: 0, ok: true }),
      result(1, { name: "lookup", t: 1, ok: true, durationMs: 1, result: "x" }),
      call(2, { name: "lookup", args: { name: "round-two" }, t: 0, ok: true }),
      result(2, { name: "lookup", t: 1, ok: true, durationMs: 1, result: "y" }),
    ];

    assert.deepEqual(
      buildSteps(events, 1).map((s) => s.what),
      ["round-one"]
    );
    assert.deepEqual(
      buildSteps(events, 2).map((s) => s.what),
      ["round-two"]
    );
  });

  test("a result with no call before it is dropped, not invented into a step", () => {
    const steps = buildSteps(
      [result(1, { name: "lookup", t: 0, ok: false, durationMs: 0, error: "orphaned" })],
      1
    );

    assert.deepEqual(steps, []);
  });

  test("two calls in a row each get their own result", () => {
    const steps = buildSteps(
      [
        call(1, { name: "lookup", args: { name: "first" }, t: 0, ok: true }),
        result(1, { name: "lookup", t: 1, ok: true, durationMs: 1, result: "a" }),
        call(1, { name: "lookup", args: { name: "second" }, t: 2, ok: true }),
        result(1, { name: "lookup", t: 3, ok: false, durationMs: 1, error: "broke" }),
      ],
      1
    );

    assert.deepEqual(
      steps.map((s) => [s.what, s.ok]),
      [
        ["first", true],
        ["second", false],
      ]
    );
  });

  test("a `names` that is not a list of strings is not a batch", () => {
    const steps = buildSteps(
      [
        call(1, { name: "lookup", args: { names: "alpha" }, t: 0, ok: true }),
        result(1, { name: "lookup", t: 1, ok: true, durationMs: 1, result: "x" }),
      ],
      1
    );

    assert.equal(steps[0].batchItems, undefined);
    assert.equal(steps[0].what, "something", "no name to show, rather than a broken batch");
  });

  test("no rows for the round asked about is no steps", () => {
    assert.deepEqual(buildSteps([], 1), []);
    assert.deepEqual(
      buildSteps([call(2, { name: "lookup", args: { name: "other" }, t: 0, ok: true })], 1),
      []
    );
  });
});

describe("the review view", () => {
  const five: Scenario[] = [
    { text: "shows the picture fullscreen", outward: false },
    { text: "fades it after five seconds", outward: false },
    { text: "plays the soundclip", outward: false },
    { text: "lets chat pick the picture", outward: true },
    { text: "scales to the stream resolution", outward: false },
  ];

  test("it is the review state, with the sentences and nothing else", () => {
    const view = buildReviewView({
      jobId: "job-1",
      description: "picture on my stream for 5 seconds",
      scenarios: five,
      problems: [],
    });

    assert.equal(view.status, "scenarios");
    assert.equal(view.draft?.rows.length, 5);
    assert.equal(view.description, "picture on my stream for 5 seconds");
    // No rounds: nothing has been built yet, and showing an empty round section would imply
    // otherwise.
    assert.deepEqual(view.rounds, []);
    assert.equal(view.preface.drafting?.scenarios, 5);
  });

  /**
   * This flag is what scopes the second triage pass. A sentence that starts `edited: true`
   * because it came off a previous run would send an untouched sentence through a triage call
   * that can only reach the same verdict it already did — costing a round to learn nothing.
   */
  test("every row starts unedited, whatever it arrived as", () => {
    const view = buildReviewView({
      jobId: "job-1",
      description: "d",
      scenarios: five,
      problems: [],
    });

    assert.deepEqual(
      view.draft?.rows.map((r) => r.edited),
      [false, false, false, false, false]
    );
  });

  test("the outward flag survives, because the row is what shows it", () => {
    const view = buildReviewView({
      jobId: "job-1",
      description: "d",
      scenarios: five,
      problems: [],
    });

    assert.deepEqual(
      view.draft?.rows.map((r) => r.outward),
      [false, false, false, true, false]
    );
  });

  test("parked sentences keep their index into the list", () => {
    const problems: ScenarioProblem[] = [
      { index: 4, reason: "no way to read the stream resolution", missing: "output size" },
    ];
    const view = buildReviewView({
      jobId: "job-1",
      description: "d",
      scenarios: five,
      problems,
    });

    // The index is positional and must stay that way: it is what the row looks up, and a
    // verdict on the wrong sentence is worse than no verdict.
    assert.equal(view.draft?.rows[4].text, "scales to the stream resolution");
    assert.deepEqual(view.draft?.problems, problems);
  });

  test("token counts default to zero rather than undefined", () => {
    const view = buildReviewView({
      jobId: "job-1",
      description: "d",
      scenarios: five,
      problems: [],
    });

    // The header adds these to each other before deciding whether to show a token count, and
    // undefined + undefined is NaN, which renders as "NaN tokens".
    assert.equal(view.totalInputTokens, 0);
    assert.equal(view.totalOutputTokens, 0);
    assert.equal(view.totalInputTokens + view.totalOutputTokens, 0);
  });
});

describe("the preface building up", () => {
  const base: GenerationTimelineView = {
    jobId: "job-1",
    description: "picture for 5 seconds",
    status: "running",
    preface: {},
    rounds: [],
    totalDurationMs: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
  };

  test("while triaging, only the first row is going", () => {
    const timeline = { ...base, activePhase: "triaging" as const };

    assert.deepEqual(
      (["triaging", "drafting"] as const).map((p) => prefaceState(p, timeline)),
      ["active", "pending"]
    );
  });

  test("triage ticks over when drafting starts", () => {
    const timeline = {
      ...base,
      activePhase: "drafting" as const,
      preface: { triage: { verdict: "build" as const, durationMs: 1800 } },
    };

    assert.deepEqual(
      (["triaging", "drafting"] as const).map((p) => prefaceState(p, timeline)),
      // The one that used to be wrong: a finished check that kept spinning because
      // `activePhase` had already moved past it.
      ["done", "active"]
    );
  });

  test("a repair phase leaves every preface row done", () => {
    const timeline = {
      ...base,
      activePhase: "writing" as const,
      preface: {
        triage: { verdict: "build" as const, durationMs: 1800 },
        drafting: { scenarios: 5, durationMs: 6400 },
      },
    };

    assert.deepEqual(
      (["triaging", "drafting"] as const).map((p) => prefaceState(p, timeline)),
      ["done", "done"]
    );
  });

  test("a run waiting on the streamer shows no spinner anywhere", () => {
    // The review step is the case that matters: `activePhase` is whatever the run last
    // reported, and the run is not working. A spinner there would be the machine looking busy
    // on the one screen that is waiting for a click.
    const timeline: GenerationTimelineView = {
      ...base,
      status: "scenarios",
      activePhase: "specifying",
      preface: {
        triage: { verdict: "build", durationMs: 1800 },
        drafting: { scenarios: 5, durationMs: 6400 },
      },
    };

    assert.deepEqual(
      (["triaging", "drafting"] as const).map((p) => prefaceState(p, timeline)),
      ["done", "done"]
    );
  });

  test("a stopped run with no phase at all still shows everything done", () => {
    const timeline: GenerationTimelineView = { ...base, status: "failed" };

    assert.deepEqual(
      (["triaging", "drafting"] as const).map((p) => prefaceState(p, timeline)),
      ["done", "done"]
    );
  });

  test("the in-flight round waits for drafting, not for the run", () => {
    assert.equal(hasReachedBundle({ ...base, activePhase: "triaging" }), false);
    assert.equal(hasReachedBundle({ ...base, activePhase: "drafting" }), false);
    assert.equal(hasReachedBundle({ ...base, activePhase: "specifying" }), true, "the tests call is not a preface row but it is a bundle phase");
    assert.equal(hasReachedBundle({ ...base, activePhase: "writing" }), true);
    assert.equal(hasReachedBundle({ ...base, activePhase: "testing" }), true);
  });

  test("a run with no phase reported is not held back forever", () => {
    // An older runtime, or a poll that caught the run between phases. Showing preface rows
    // and no bundle row would leave a run that is plainly writing looking like it is still
    // deciding whether to.
    assert.equal(hasReachedBundle({ ...base }), true);
  });

  test("a run that finished drafting shows the round regardless of phase", () => {
    assert.equal(
      hasReachedBundle({
        ...base,
        activePhase: "drafting",
        preface: { drafting: { scenarios: 5, durationMs: 6400 } },
      }),
      true
    );
  });
});

describe("a phase name that lies", () => {
  const base: GenerationTimelineView = {
    jobId: "job-1",
    description: "picture for 5 seconds",
    status: "running",
    preface: {},
    rounds: [],
    totalDurationMs: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
  };
  const both = ["triaging", "drafting"] as const;

  test("results beat the phase name, when approving an edited draft", () => {
    // `approvePhase` sets `job.phase = "triaging"` for the second pass — the same name the
    // first triage used. Both rows below carry results, so both are finished, and the only
    // thing saying otherwise is the phase name. This is the state that greyed "Worked out
    // what it would do" back out to a placeholder on the step the streamer had just
    // confirmed, right before they paid for it.
    const timeline: GenerationTimelineView = {
      ...base,
      activePhase: "triaging",
      preface: {
        triage: { verdict: "build", durationMs: 1840 },
        drafting: { scenarios: 6, durationMs: 6420 },
      },
    };

    assert.deepEqual(both.map((p) => prefaceState(p, timeline)), ["done", "done"]);
  });

  test("the same phase, mid-first-pass, is still active", () => {
    // The guard on the case above: without results, "triaging" has to mean triaging.
    const timeline: GenerationTimelineView = { ...base, activePhase: "triaging" };

    assert.deepEqual(both.map((p) => prefaceState(p, timeline)), ["active", "pending"]);
  });

  test("a result for one phase does not finish the next", () => {
    const timeline: GenerationTimelineView = {
      ...base,
      activePhase: "drafting",
      preface: { triage: { verdict: "build", durationMs: 1840 } },
    };

    assert.deepEqual(both.map((p) => prefaceState(p, timeline)), ["done", "active"]);
  });

  test("a revision shows no preface at all", () => {
    // No triage, no drafting — it is editing a bundle that already exists. Two greyed rows
    // promising work that was never going to happen is worse than no rows.
    const timeline: GenerationTimelineView = { ...base, activePhase: "revising" };

    assert.equal(showPreface(timeline), false);
  });

  test("a fresh build shows the preface, even before anything has landed", () => {
    assert.equal(showPreface({ ...base, activePhase: "triaging" }), true);
    assert.equal(showPreface({ ...base, activePhase: "drafting" }), true);
  });

  test("a run that has drafted something has a preface, phase or not", () => {
    assert.equal(
      showPreface({ ...base, activePhase: "writing", preface: { drafting: { scenarios: 5, durationMs: 100 } } }),
      true
    );
  });

  test("the bundle step waits for the results, not just the phase name", () => {
    // Same trap, one level down: the second triage means `activePhase` is "triaging", and
    // reading that as "still deciding" would also hide the bundle row the streamer is
    // waiting to see.
    assert.equal(
      hasReachedBundle({
        ...base,
        activePhase: "triaging",
        preface: {
          triage: { verdict: "build", durationMs: 1840 },
          drafting: { scenarios: 6, durationMs: 6420 },
        },
      }),
      true
    );
    // Genuinely still drafting, with nothing drafted yet.
    assert.equal(hasReachedBundle({ ...base, activePhase: "drafting" }), false);
    assert.equal(hasReachedBundle({ ...base, activePhase: "triaging" }), false);
  });
});

describe("the round in flight", () => {
  const base: GenerationTimelineView = {
    jobId: "job-1",
    description: "d",
    status: "running",
    preface: { drafting: { scenarios: 5, durationMs: 100 } },
    rounds: [],
    totalDurationMs: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
  };
  const oneDone = {
    ...base,
    rounds: [
      {
        index: 1,
        phase: "drafting-bundle" as const,
        title: "Wrote the bundle",
        steps: [],
        problems: ["logic.test.ts: nope"],
        terminated: "answered" as const,
        durationMs: 1,
        inputTokens: 1,
        outputTokens: 1,
      },
    ],
  };

  test("round 2 shows while round 1 is already finished", () => {
    // The bug: `rounds.length === 0` meant the in-flight row vanished the moment round 1
    // landed, and round 2 had no representation at all until round 2 finished. A header
    // reading "Round 2 of 3" above a list that stopped at round 1.
    assert.equal(inFlightRound({ ...oneDone, activeRound: 2 }), 2);
  });

  test("round 1 shows before any round is finished", () => {
    assert.equal(inFlightRound({ ...base, activeRound: 1 }), 1);
  });

  test("a round that has just finished is not also in flight", () => {
    // `activeRound` stays at the round the loop is on while its result is recorded, so
    // equality is the boundary — the section and the row must not both claim it.
    assert.equal(inFlightRound({ ...oneDone, activeRound: 1 }), undefined);
    assert.equal(inFlightRound({ ...base, activeRound: 1, status: "paused" }), undefined);
  });

  test("no row before the bundle, or without a round number", () => {
    assert.equal(
      inFlightRound({ ...base, preface: {}, activePhase: "triaging" as const, activeRound: 1 }),
      undefined,
      "triage is not a round"
    );
    assert.equal(inFlightRound(base), undefined, "no activeRound means an older runtime");
  });

  test("the label is the phase, and the round number is in it", () => {
    assert.equal(roundPhaseLabel("writing", 1), "Writing the bundle");
    assert.equal(roundPhaseLabel("fixing", 2), "Fixing it (round 2)");
    assert.equal(roundPhaseLabel("checking", 2), "Checking it builds");
    assert.equal(roundPhaseLabel("testing", 2), "Running its tests");
    assert.equal(roundPhaseLabel("compiling", 2), "Putting it on the overlay");
    assert.equal(roundPhaseLabel(undefined, 2), "Working on it", "never blank");
  });
});

describe("how a round says it ended", () => {
  test("a round with no problems worked", () => {
    assert.equal(
      roundTermination({ problemCount: 0, isLast: true, status: "done" }),
      "answered"
    );
  });

  test("a round that failed and was fixed by a later one is repaired", () => {
    // The bug this fixes: this returned `answered`, so the calmest word in the vocabulary sat
    // on the one section with its problems listed underneath it. And it is the *normal* shape
    // of a repair loop — nearly every successful generation has one of these rounds.
    assert.equal(
      roundTermination({ problemCount: 1, isLast: false, status: "done" }),
      "repaired"
    );
    assert.equal(
      roundTermination({ problemCount: 3, isLast: false, status: "failed" }),
      "repaired",
      "a later round went on regardless of how the run as a whole ended"
    );
  });

  test("only the last round of a failed run is stuck", () => {
    assert.equal(
      roundTermination({ problemCount: 2, isLast: true, status: "failed" }),
      "stuck"
    );
  });

  test("a round being fixed right now is not stuck", () => {
    // `stuck` means the loop gave up. A run still going is in progress, and a stuck badge on a
    // round that is actively being repaired is its own kind of lie.
    assert.equal(
      roundTermination({ problemCount: 1, isLast: true, status: "running" }),
      "answered"
    );
    assert.equal(
      roundTermination({ problemCount: 1, isLast: false, status: "paused" }),
      "repaired"
    );
  });

  test("no problems is answered whatever else is true", () => {
    for (const status of ["done", "failed", "paused", "running"] as const) {
      assert.equal(roundTermination({ problemCount: 0, isLast: true, status }), "answered");
    }
  });
});

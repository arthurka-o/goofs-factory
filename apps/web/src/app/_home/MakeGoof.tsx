"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  CreateContext,
  GenerationJob,
  GenerationPhase,
  GenerationTimelineView,
  Scenario,
  ScenarioProblem,
  SubmittedScenario,
  TriageReport,
  ToolEventView,
} from "@goofs/types";
import { GenerationTimeline } from "./GenerationTimeline";
import { buildSteps } from "./timeline.steps";
import type { RoundView } from "@goofs/types";

/**
 * The whole creation flow, on the page a streamer lands on.
 *
 * Step 1 of [the creation flow](../../../../../docs/Goof%20Creation%20Flow.md): one field, and
 * everything that grows out of it. The screen may say what exists; it may not ask what the
 * streamer needs. No capability picker, no list of primitives — assembling a bit out of those
 * is the modelling the streamer came here to avoid.
 */

const POLL_MS = 2000;

interface Rework {
  description: string;
  overridden: boolean;
  scenarios: Scenario[];
  problems: ScenarioProblem[];
}

interface Props {
  context: CreateContext | null;
}

/** True for a runtime that is at least scripted — local dev, no real key configured. */
function vendorConfigured(context: CreateContext | null): boolean {
  return context?.provider.real ?? false;
}

export function MakeGoof({ context }: Props) {
  const router = useRouter();
  const [description, setDescription] = useState("");
  const [job, setJob] = useState<GenerationJob | null>(null);
  /**
   * The tool rows from the last poll, kept beside the job rather than inside it because they
   * are a projection of the log and the job is what the rest of the screen is written against.
   * Empty until the run's agent loop writes its first row, which on a v1 run is never.
   */
  const [toolEvents, setToolEvents] = useState<ToolEventView[]>([]);
  const [reworking, setReworking] = useState<Rework | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  const running = job?.status === "running";

  /**
   * `override` is only ever true on a resubmit past a triage refusal, and the text is passed
   * in rather than read from state because that resubmit sends the description the refusal was
   * about, not whatever is in the box by then.
   */
  const submit = useCallback(
    async (text: string, override = false, scenarios: SubmittedScenario[] = []) => {
      if (!context) return;
      setError(null);

      const res = await fetch("/api/goofs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          description: text,
          override,
          scenarios,
          platforms: context.platforms.default,
        }),
      });
      const body = (await res.json()) as { ok: boolean; job?: GenerationJob; error?: string };

      if (!res.ok || !body.job) {
        setError(body.error ?? "Could not start generating.");
        return;
      }
      setJob(body.job);
      setToolEvents([]);
    },
    [context]
  );

  /**
   * Polls until the job settles, then hands the streamer to the panel.
   *
   * Landing them on the goof rather than on a success screen is the point of step 10 existing
   * at all: the step after "your goof is built" is watching it work. The panel opens in
   * dry-mode with the rehearsal cast available, so nothing they do next needs a live viewer.
   */
  useEffect(() => {
    if (!running || !job) return;

    let cancelled = false;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/goofs/${job.id}`);
      const body = (await res.json()) as {
        ok: boolean;
        job?: GenerationJob;
        toolEvents?: ToolEventView[];
        error?: string;
      };
      if (cancelled) return;

      if (!res.ok || !body.job) {
        // A 404 is usually the runtime having restarted under `tsx watch`, which loses jobs
        // held in memory. Nothing is recoverable, so say so rather than polling forever.
        setError(body.error ?? "Lost track of that generation.");
        setJob(null);
        return;
      }

      setJob(body.job);
      setToolEvents(body.toolEvents ?? []);
      if (body.job.status === "done" && body.job.instanceId) {
        router.push(`/control/${body.job.instanceId}`);
      }
    }, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [running, job, router]);

  const startFromExample = () => {
    if (!context) return;
    setDescription(context.placeholder);
    fieldRef.current?.focus();
  };

  const reopen = (text: string) => {
    setDescription(text);
    setJob(null);
    setToolEvents([]);
    setReworking(null);
    fieldRef.current?.focus();
  };

  /**
   * Stops the in-flight generation at the next phase boundary. The local job is cleared
   * either way: 200 means the runtime got the signal, 409 means the job had already
   * finished (the streamer would have seen the result via the next poll), and 404 means
   * the runtime forgot it (a `tsx watch` restart). All three end the polling loop the
   * same way — the streamer lands back on the description box with their text intact.
   */
  const stop = useCallback(async () => {
    if (!job) return;
    await fetch(`/api/goofs/${job.id}`, { method: "DELETE" });
    setJob(null);
    setToolEvents([]);
    setError("Cancelled");
  }, [job]);

  if (!context) {
    return (
      <section className="newgoof">
        <h2>Make a goof</h2>
        <p className="error">
          Cannot reach the runtime — start it with <code>pnpm dev</code>.
        </p>
      </section>
    );
  }

  if (reworking) {
    return (
      <ScenarioReview
        key="rework"
        description={reworking.description}
        scenarios={reworking.scenarios}
        problems={reworking.problems}
        onEdit={() => reopen(reworking.description)}
        onApprove={(approved) => {
          setReworking(null);
          void submit(reworking.description, reworking.overridden, approved);
        }}
      />
    );
  }

  if (job && job.status === "blocked" && job.triage) {
    return (
      <TriageBlocked
        description={job.description}
        report={job.triage}
        onEdit={() => reopen(job.description)}
        // The narrowed description goes back in the box rather than straight to the model.
        // Triage may propose dropping a clause; it may not decide on the streamer's behalf
        // that they did not want it.
        onNarrow={(text) => reopen(text)}
        onOverride={() => void submit(job.description, true)}
      />
    );
  }

  if (job && job.status === "scenarios" && job.scenarios) {
    return (
      <ScenarioReview
        // Remounted per job, so the second pass coming back with a sentence to fix reloads
        // the list rather than editing the one the streamer already submitted.
        key={job.id}
        description={job.description}
        scenarios={job.scenarios}
        problems={job.scenarioProblems ?? []}
        onEdit={() => reopen(job.description)}
        onApprove={(approved) =>
          void submit(job.description, job.overridden === true, approved)
        }
      />
    );
  }

  if (
    job &&
    job.status === "failed" &&
    job.scenarios &&
    job.failingScenarios &&
    job.failingScenarios.length > 0
  ) {
    return (
      <GenerationStuck
        job={job}
        onEdit={() => reopen(job.description)}
        onRework={() =>
          setReworking({
            description: job.description,
            overridden: job.overridden === true,
            scenarios: job.scenarios!,
            problems: job
              .failingScenarios!.map((text) => ({
                index: job.scenarios!.findIndex((scenario) => scenario.text === text),
                reason:
                  "The goof could not get this one right, even after correcting itself." +
                  " Reword it so it is easier to pin down, or take it out.",
              }))
              .filter((problem) => problem.index >= 0),
          })
        }
      />
    );
  }

  if (job && job.status !== "done") {
    // Live view: the model-activity timeline for an active job, from the poll's job + tool
    // rows. The fixture that stood in here is gone; `/preview/timeline` still renders it.
    return (
      <LiveTimelineForJob
        job={job}
        toolEvents={toolEvents}
        onEdit={() => reopen(job.description)}
        onStop={job.status === "running" ? stop : undefined}
      />
    );
  }

  return (
    <section className="newgoof">
      <h2>Make a goof</h2>
      <textarea
        ref={fieldRef}
        className="newgoof-field"
        rows={4}
        value={description}
        placeholder={context.placeholder}
        onChange={(event) => setDescription(event.target.value)}
        disabled={running}
      />
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={description.trim().length === 0 || running}
          onClick={() => void submit(description)}
        >
          Build it
        </button>
        <button type="button" className="btn-quiet" onClick={startFromExample}>
          Try an example
        </button>
      </div>

      {error ? <p className="error">{error}</p> : null}

      {!vendorConfigured(context) ? (
        <p className="error">
          No AI vendor is configured, so nothing can be generated yet. Set <code>LLM_PROVIDER</code>{" "}
          and its key, then check it with <code>llm-probe</code>.
        </p>
      ) : null}
    </section>
  );
}

/**
 * What a generation looks like while it happens — a vertical log of named steps that appear
 * as the run reaches them and stay put once they finish. See `useStepLog` for how the
 * derivation from `job` state works.
 */

/**
 * The steps a generation walks through. Each one is its own row in the log: it appears when
 * its phase starts and stays until the run ends, so the streamer sees a growing list of what
 * the model has done so far rather than a single label that swaps on every poll.
 *
 *   - "triage" / "draft" only show on a fresh description; an override skips both.
 *   - "tests" shows once the run has reached the round loop.
 *   - "round-N" shows for each completed round, plus an in-progress one (active) while the
 *     next repair round is being written / checked / tested.
 *   - "compile" / "install" show only at the end of the run.
 *
 * The list is monotonic: phases do not unrun, and a round that landed stays landed. The
 * `status` on the active row flips to `done` (or `failed`) when the next row appears or when
 * the job settles.
 */
type StepStatus = "active" | "done" | "failed";

interface Step {
  id: string;
  title: string;
  detail?: string;
  status: StepStatus;
}

/**
 * Ordered list of the run phases. Used to translate "what phase is the job in?" into
 * "what has it already cleared?" — anything with a higher index has finished.
 */
const PHASE_ORDER: GenerationPhase[] = [
  "triaging",
  "drafting",
  "specifying",
  "writing",
  "revising",
  "fixing",
  "checking",
  "testing",
  "compiling",
];

const PHASE_STEP_TITLE: Partial<Record<GenerationPhase, string>> = {
  triaging: "Checking we can build it",
  drafting: "Working out what it would do",
  specifying: "Writing the acceptance tests",
  compiling: "Building it for the overlay",
};

/**
 * Whether the job has cleared `phase` — i.e. that phase has already finished.
 *
 * `GenerationProgress` is only rendered for `status` of `running`, `done`, or `failed`
 * (the other statuses branch to their own components), so this is the full state space.
 *
 * Triage is special: it is the gate, and any later phase implies it ran. The draft phase
 * similarly implies triage. The intra-round phases (writing / revising / fixing / checking
 * / testing) all happen *inside* a round, so the round-step rows below carry the "this round
 * is in progress" signal — the fixed-phase rows above only fire once.
 */
function hasPassed(job: GenerationJob, target: GenerationPhase): boolean {
  if (target === "triaging") {
    return job.phase !== undefined && job.phase !== "triaging";
  }
  if (target === "drafting") {
    if (job.rounds.length > 0) return true;
    if (job.status === "done" || job.status === "failed") return true;
    if (job.phase) {
      const idx = PHASE_ORDER.indexOf(job.phase);
      if (idx >= 2) return true; // specifying or later
    }
    return false;
  }
  if (target === "specifying") {
    if (job.rounds.length > 0) return true;
    if (job.status === "done" || job.status === "failed") return true;
    if (job.phase) {
      const idx = PHASE_ORDER.indexOf(job.phase);
      if (idx >= 3) return true; // writing or later
    }
    return false;
  }
  if (target === "compiling") {
    return job.status === "done";
  }
  return false;
}

function deriveSteps(job: GenerationJob): Step[] {
  const steps: Step[] = [];

  const skippedTriage = job.overridden === true;
  if (!skippedTriage) {
    if (job.phase === "triaging") {
      steps.push({ id: "triage", title: PHASE_STEP_TITLE.triaging!, status: "active" });
    } else if (hasPassed(job, "triaging")) {
      steps.push({ id: "triage", title: PHASE_STEP_TITLE.triaging!, status: "done" });
    }

    if (job.phase === "drafting") {
      steps.push({ id: "draft", title: PHASE_STEP_TITLE.drafting!, status: "active" });
    } else if (hasPassed(job, "drafting")) {
      steps.push({ id: "draft", title: PHASE_STEP_TITLE.drafting!, status: "done" });
    }
  }

  // The acceptance-tests call is always one step, whether the run started from a fresh
  // description or from a reviewed draft.
  if (job.phase === "specifying") {
    steps.push({ id: "tests", title: PHASE_STEP_TITLE.specifying!, status: "active" });
  } else if (job.rounds.length > 0 || hasPassed(job, "specifying")) {
    steps.push({ id: "tests", title: PHASE_STEP_TITLE.specifying!, status: "done" });
  }

  // Completed rounds. The "active" row for the in-flight round sits below, so the order is
  // strictly chronological: each finished round above, the running one last.
  for (const round of job.rounds) {
    const detail =
      round.problems.length === 0
        ? "everything checks out"
        : `${round.problems.length} problem${round.problems.length === 1 ? "" : "s"} to fix`;
    steps.push({
      id: `round-${round.round}`,
      title:
        round.round === 1
          ? "Wrote it"
          : `Fixed it (round ${round.round} of ${job.maxRounds})`,
      detail,
      status: "done",
    });
  }

  // The in-flight round: writing / revising / fixing / checking / testing. It is "active"
  // until it lands in `rounds[]`, at which point the next pass picks it up.
  if (
    job.status === "running" &&
    (job.phase === "writing" ||
      job.phase === "revising" ||
      job.phase === "fixing" ||
      job.phase === "checking" ||
      job.phase === "testing")
  ) {
    const nextRound = job.rounds.length + 1;
    steps.push({
      id: `round-${nextRound}`,
      title:
        nextRound === 1
          ? "Wrote it"
          : `Fixing it (round ${nextRound} of ${job.maxRounds})`,
      status: "active",
    });
  }

  if (job.phase === "compiling") {
    steps.push({ id: "compile", title: PHASE_STEP_TITLE.compiling!, status: "active" });
  } else if (job.status === "done") {
    steps.push({ id: "compile", title: PHASE_STEP_TITLE.compiling!, status: "done" });
  }

  if (job.status === "done") {
    steps.push({ id: "install", title: "Installed", status: "done" });
  }

  if (job.status === "failed" && steps.length > 0) {
    const last = steps[steps.length - 1];
    if (last.status === "active") last.status = "failed";
  }

  return steps;
}

/**
 * The current step list, with the active one's id held stable so React does not rebuild the
 * DOM row mid-poll. A new step appended at the tail is what actually adds a row, which is
 * the visual cue the streamer reads as "something new happened".
 */
function useStepLog(job: GenerationJob): Step[] {
  const [steps, setSteps] = useState<Step[]>(() => deriveSteps(job));
  // A ref tracks the last id we appended. The derive function is monotonic, so a fresh
  // step list is the same list with the active row replaced — React keeps the same key.
  const lastIdsRef = useRef<string[]>(steps.map((s) => s.id));

  useEffect(() => {
    const next = deriveSteps(job);
    // Only setState when something actually changed, so a no-op poll does not re-render.
    const ids = next.map((s) => s.id).join("|");
    const statuses = next.map((s) => s.status).join("|");
    const prevIds = lastIdsRef.current.join("|");
    const prevStatuses = steps.map((s) => s.status).join("|");
    if (ids === prevIds && statuses === prevStatuses) return;
    lastIdsRef.current = next.map((s) => s.id);
    setSteps(next);
  }, [job, steps]);

  return steps;
}

function GenerationProgress({
  job,
  onEdit,
  onStop,
}: {
  job: GenerationJob;
  onEdit: () => void;
  onStop?: () => void;
}) {
  const failed = job.status === "failed";
  const steps = useStepLog(job);
  const spent = job.rounds.reduce(
    (sum, round) => sum + round.inputTokens + round.outputTokens,
    0
  );

  return (
    <section className="card">
      <div className="card-head">
        <strong>{failed ? "That did not work" : "Writing your goof"}</strong>
        {spent > 0 ? <span className="muted">{spent.toLocaleString()} tokens so far</span> : null}
      </div>
      <div className="card-body">
        {/*
          A vertical log of what the run has done. Each row is a step the model has reached
          (triage, draft, write tests, write a round, build it, install it); new rows appear
          at the bottom and the older ones stay put. The active row has a spinner instead of
          a check, so the eye lands where work is happening without the whole list re-rendering.
        */}
        <ol className="step-log">
          {steps.map((step) => (
            <li key={step.id} className={`step step-${step.status}`}>
              <span className="step-dot" aria-hidden />
              <span className="step-title">{step.title}</span>
              {step.detail ? <span className="step-detail">— {step.detail}</span> : null}
            </li>
          ))}
        </ol>

        {failed ? (
          <>
            <p className="hint">
              {job.error ??
                "The model could not get this one right, even after correcting itself."}
            </p>
            {job.problems && job.problems.length > 0 ? (
              <details>
                <summary>What was still wrong</summary>
                <pre>{job.problems.join("\n")}</pre>
              </details>
            ) : null}
            <div className="row">
              <button type="button" onClick={onEdit}>
                Edit and try again
              </button>
            </div>
          </>
        ) : onStop ? (
          <div className="row">
            <button type="button" onClick={onStop}>
              Stop
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * The live view. Renders the v2 model-activity timeline while a job runs, and the same
 * component renders the read-only History view on `?s=history`.
 *
 * Fed by the poll: the `GenerationJob` for the rounds and their problems, and the run's tool
 * rows for what the model did inside each one. The `MOCK_TIMELINE` flag that stood in for
 * those rows is gone — a flag that renders a fixture for a real run is a way to ship a lie,
 * and the visual review it was for still has a home at `/preview/timeline`.
 */
function LiveTimelineForJob({
  job,
  toolEvents,
  onEdit,
  onStop,
}: {
  job: GenerationJob;
  toolEvents: ToolEventView[];
  onEdit: () => void;
  onStop?: () => void;
}) {
  const timeline = useTimelineView(job, toolEvents);

  return (
    <div>
      <GenerationTimeline
        timeline={timeline}
        onContinue={() => {
          /* TODO: continue round budget. Lives in the runtime change (fix 1 + paused-state wiring). */
        }}
        onRestart={() => {
          /* TODO: spawn a fresh job with the same description. */
        }}
        onEdit={onEdit}
      />
      {onStop && timeline.status !== "paused" ? (
        <div className="row" style={{ marginTop: "1rem" }}>
          <button type="button" onClick={onStop}>
            Stop
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Derives a `GenerationTimelineView` from a polled `GenerationJob` and the run's tool rows.
 *
 * The job carries the rounds and their problems; the rows carry what the model did inside
 * each one. Neither is derivable from the other, which is why the poll returns both.
 */
function useTimelineView(
  job: GenerationJob,
  toolEvents: ToolEventView[]
): GenerationTimelineView {
  const preface = buildPreface(job);
  const rounds = job.rounds.map<RoundView>((round, idx) => {
    const isLast = idx === job.rounds.length - 1;
    const terminated = ((): RoundView["terminated"] => {
      if (round.problems.length === 0) return "answered";
      // Heuristic only; the runtime will emit a real terminated reason when fix 1 lands.
      if (job.status === "failed" && isLast) return "stuck";
      return "answered";
    })();
    return {
      index: round.round,
      phase:
        round.round === 1 && idx === 0 ? "drafting-bundle" : "fixing-bundle",
      title:
        round.round === 1 && idx === 0
          ? "Wrote the bundle"
          : `Fixed it (round ${round.round} of ${job.maxRounds})`,
      steps: buildSteps(toolEvents, round.round),
      problems: round.problems,
      terminated,
      durationMs: 0,
      inputTokens: round.inputTokens,
      outputTokens: round.outputTokens,
    };
  });

  const isRunning = job.status === "running";
  const totalInput = rounds.reduce((s, r) => s + r.inputTokens, 0);
  const totalOutput = rounds.reduce((s, r) => s + r.outputTokens, 0);

  return {
    jobId: job.id,
    description: job.description,
    status: job.status,
    preface,
    rounds,
    totalDurationMs: isRunning && job.startedAt > 0 ? Date.now() - job.startedAt : 0,
    totalInputTokens: totalInput,
    totalOutputTokens: totalOutput,
    ...(job.status === "failed"
      ? {
          failure: {
            ...(job.error ? { error: job.error } : {}),
            problems: job.problems ?? [],
            ...(job.failingScenarios ? { failingScenarios: job.failingScenarios } : {}),
          },
        }
      : {}),
    ...(job.status === "done" && job.definitionId
      ? {
          result: {
            definitionId: job.definitionId,
            ...(job.instanceId ? { instanceId: job.instanceId } : {}),
            name: job.name ?? job.definitionId,
          },
        }
      : {}),
  };
}

function buildPreface(job: GenerationJob): GenerationTimelineView["preface"] {
  const preface: GenerationTimelineView["preface"] = {};
  // `triage` and `drafting` are only meaningful when the job has scenarios attached — i.e.
  // it went through the scenario-review screen. A revision has neither.
  if (job.scenarios !== undefined) {
    preface.triage = { verdict: "build", durationMs: 0 };
    preface.drafting = { scenarios: job.scenarios.length, durationMs: 0 };
  }
  // `specifying` is always present once rounds exist — the tests call always runs first.
  if (job.rounds.length > 0) {
    preface.specifying = { cases: 0, durationMs: 0 };
  }
  return preface;
}

/**
 * A generation that ran out of rounds — escalated in the streamer's own words rather than in
 * the repair loop's.
 *
 * `job.problems` is `file:line: message`, written so a model can locate what to fix. A
 * streamer cannot act on "logic.test.ts:0: …", and showing it to them is
 * [the exact failure](../../../../../docs/Goof%20Creation%20Flow.md) step 8's escalation is
 * designed against: "we can't do that" arriving as three red rounds. The runtime matches the
 * failing test cases back to the sentences that named them (`GenerationJob.failingScenarios`),
 * so this screen can point at the sentence to reword and send the streamer back to the review
 * screen — step 6 again, with the changed set. The raw problems stay one disclosure away for
 * anyone who wants them.
 */
function GenerationStuck({
  job,
  onRework,
  onEdit,
}: {
  job: GenerationJob;
  onRework: () => void;
  onEdit: () => void;
}) {
  const failing = job.failingScenarios ?? [];

  return (
    <section className="card">
      <div className="card-head">
        <strong>It couldn&rsquo;t get this right</strong>
      </div>
      <div className="card-body">
        <p>
          The goof was written and corrected {job.rounds.length} time
          {job.rounds.length === 1 ? "" : "s"}, and still could not do{" "}
          {failing.length === 1 ? "this" : "these"}:
        </p>

        <ul className="scenarios">
          {failing.map((text) => (
            <li className="scenario parked" key={text}>
              {text}
            </li>
          ))}
        </ul>

        <div className="row">
          <button type="button" onClick={onRework}>
            Reword and try again
          </button>
          <button type="button" className="btn-quiet" onClick={onEdit}>
            Change the description instead
          </button>
        </div>

        {job.problems && job.problems.length > 0 ? (
          <details>
            <summary>What the checks said</summary>
            <pre>{job.problems.join("\n")}</pre>
          </details>
        ) : null}
      </div>
    </section>
  );
}

/**
 * A description that did not get past step 2, and what the streamer can do about it.
 *
 * The three outcomes read differently on purpose. *We cannot build this* names a missing
 * capability and keeps the streamer's last word — the button is right there, because the
 * expensive mistake this gate can make is a wrong no, and a streamer told no is out of the
 * flow with nothing left to correct it. *We will not build this* has no such button: an
 * override the streamer controls is not a policy, and offering one would say we did not mean
 * it. And a partial yes is a proposal, not a decision — it puts the narrower description in
 * the box for them to read and edit, rather than quietly building something smaller than what
 * they asked for.
 */
function TriageBlocked({
  description,
  report,
  onEdit,
  onNarrow,
  onOverride,
}: {
  description: string;
  report: TriageReport;
  onEdit: () => void;
  onNarrow: (text: string) => void;
  onOverride: () => void;
}) {
  const heading =
    report.outcome === "partial"
      ? "Most of this we can build"
      : report.outcome === "will_not_build"
        ? "We won't build this one"
        : "We can't build this yet";

  return (
    <section className="card">
      <div className="card-head">
        <strong>{heading}</strong>
      </div>
      <div className="card-body">
        <p>{report.reason}</p>

        {report.missing ? (
          <p className="hint">
            What the platform has no way to do: <strong>{report.missing}</strong>.
          </p>
        ) : null}

        {report.outcome === "partial" && report.dropped ? (
          <>
            <p className="hint">
              The part we can&rsquo;t do: <strong>{report.dropped}</strong>
            </p>
            {report.buildable ? (
              <>
                <p className="muted">Here is what would get built instead:</p>
                <pre>{report.buildable}</pre>
              </>
            ) : null}
          </>
        ) : null}

        <div className="row">
          {report.outcome === "partial" && report.buildable ? (
            <button type="button" onClick={() => onNarrow(report.buildable!)}>
              Use that instead
            </button>
          ) : null}
          <button type="button" className="btn-quiet" onClick={onEdit}>
            Edit and try again
          </button>
          {report.overridable && report.outcome !== "partial" ? (
            <button type="button" className="btn-quiet" onClick={onOverride}>
              Build it anyway
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/**
 * Step 5: what would be built, before it is — the one screen a person reads instead of a
 * machine.
 *
 * The failure it exists to catch is the only one nothing downstream can. A model that misread
 * the description writes tests encoding the misreading, code that passes them, and reports
 * success: a green suite and the wrong goof, with every check in the pipeline agreeing. Five
 * sentences catch it in seconds — and catch it while the misreading is still one paragraph
 * rather than five files.
 *
 * **Approve all is the primary button and it is one click.** A creation flow that cannot be
 * rushed gets abandoned mid-stream, which is exactly when someone wants a new goof. The
 * sentences are editable because that is what makes approving them mean something; nothing
 * here forces an edit.
 */
interface ReviewRow extends SubmittedScenario {
  /** Stable across edits and deletions, so a verdict cannot slide onto another sentence. */
  key: string;
  problem?: ScenarioProblem;
}

function ScenarioReview({
  description,
  scenarios,
  problems,
  onEdit,
  onApprove,
}: {
  description: string;
  scenarios: Scenario[];
  problems: ScenarioProblem[];
  onEdit: () => void;
  onApprove: (scenarios: SubmittedScenario[]) => void;
}) {
  const [rows, setRows] = useState<ReviewRow[]>(() =>
    scenarios.map((scenario, index) => ({
      ...scenario,
      // Untouched until the streamer types in it. This is what scopes the second triage pass:
      // a draft nobody changed came from a description that already passed the gate.
      edited: false,
      key: `${index}`,
      problem: problems.find((problem) => problem.index === index),
    }))
  );

  const update = (key: string, text: string) => {
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, text, edited: true } : row))
    );
  };

  const approved = rows
    .filter((row) => row.text.trim().length > 0)
    .map(({ text, outward, edited }) => ({ text: text.trim(), outward, edited }));

  return (
    <section className="card">
      <div className="card-head">
        <strong>What it would do</strong>
        <span className="muted">{description}</span>
      </div>
      <div className="card-body">
        <ul className="scenarios">
          {rows.map((row) => (
            <li key={row.key} className={row.problem ? "scenario parked" : "scenario"}>
              <textarea
                rows={2}
                value={row.text}
                onChange={(event) => update(row.key, event.target.value)}
              />
              {row.problem ? <p className="hint">{row.problem.reason}</p> : null}
            </li>
          ))}
        </ul>

        <div className="row">
          <button
            type="button"
            className="primary"
            disabled={approved.length === 0}
            onClick={() => onApprove(approved)}
          >
            Build it
          </button>
          <button type="button" className="btn-quiet" onClick={onEdit}>
            Change description
          </button>
        </div>
      </div>
    </section>
  );
}

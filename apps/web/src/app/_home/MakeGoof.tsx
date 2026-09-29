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
import { buildReviewView, buildSteps } from "./timeline.steps";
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
      <GenerationTimeline
        // Remounted per rework, so coming back with a sentence to fix reloads the list rather
        // than editing the one already submitted.
        key="rework"
        timeline={buildReviewView({
          jobId: "rework",
          description: reworking.description,
          scenarios: reworking.scenarios,
          problems: reworking.problems,
        })}
        onEdit={() => reopen(reworking.description)}
        onApproveScenarios={(approved) => {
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
      <GenerationTimeline
        // Remounted per job, so the second pass coming back with a sentence to fix reloads
        // the list rather than editing the one the streamer already submitted.
        key={job.id}
        timeline={buildReviewView({
          jobId: job.id,
          description: job.description,
          scenarios: job.scenarios,
          problems: job.scenarioProblems ?? [],
        })}
        onEdit={() => reopen(job.description)}
        onApproveScenarios={(approved) =>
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
    // What makes the log build up one row at a time, and what keeps the round in flight
    // visible. The `preface` object only holds phases that finished, so without `activePhase`
    // the streamer watches a blank log and then three rows arrive together. And without
    // `activeRound` the run has no representation at all between one round ending and the next
    // beginning — which is a dead gap, not a quiet one.
    ...(job.phase === undefined ? {} : { activePhase: job.phase }),
    ...(job.phase === undefined || job.status !== "running"
      ? {}
      : {
          activeRound: job.round,
          activeSteps: buildSteps(toolEvents, job.round),
        }),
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

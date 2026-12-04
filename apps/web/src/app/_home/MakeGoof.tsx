"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CreateContext,
  RunEvent,
  RunJob,
  Scenario,
  ScenarioProblem,
  SubmittedScenario,
} from "@goofs/types";
import { RunView } from "./RunView";
import { ScenarioDraft } from "./ScenarioDraft";

/**
 * The whole creation flow, on the page a streamer lands on: one field, then the run.
 *
 * Step 1 asks for a description and nothing else. No capability picker, no list of primitives —
 * assembling a bit out of those is the modelling the streamer came here to avoid.
 */

const POLL_MS = 2000;

/** The review step re-entered from a failed run, so a failing sentence can be reworded. */
interface Rework {
  description: string;
  overridden: boolean;
  scenarios: Scenario[];
  problems: ScenarioProblem[];
}

export function MakeGoof({ context }: { context: CreateContext | null }) {
  const [description, setDescription] = useState("");
  const [job, setJob] = useState<RunJob | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [rework, setRework] = useState<Rework | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  /**
   * `override` is only ever true on a resubmit past a triage refusal, and the text is passed in
   * rather than read from state: that resubmit sends the description the refusal was about, not
   * whatever is in the box by then.
   */
  const submit = useCallback(
    async (text: string, override = false, scenarios: SubmittedScenario[] = []) => {
      setError(null);
      const res = await fetch("/api/goofs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          description: text,
          override,
          scenarios,
          platforms: context?.platforms.default,
        }),
      });
      const body = (await res.json()) as { ok: boolean; job?: RunJob; error?: string };
      if (!res.ok || !body.job) {
        setError(body.error ?? "Could not start generating.");
        return;
      }
      setJob(body.job);
      setEvents([]);
      setRework(null);
    },
    [context]
  );

  const jobId = job?.id;
  const running = job?.status === "running";

  useEffect(() => {
    if (!running || jobId === undefined) return;

    let cancelled = false;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/goofs/${jobId}`);
      const body = (await res.json()) as {
        ok: boolean;
        job?: RunJob;
        events?: RunEvent[];
        error?: string;
      };
      if (cancelled) return;

      if (!res.ok || !body.job) {
        // A 404 is usually the runtime having restarted under `tsx watch`, which loses the jobs
        // it held in memory. Nothing is recoverable, so say so rather than poll forever.
        setError(body.error ?? "Lost track of that generation.");
        setJob(null);
        setEvents([]);
        return;
      }
      setJob(body.job);
      setEvents(body.events ?? []);
    }, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [jobId, running]);

  const reopen = (text: string) => {
    setDescription(text);
    setJob(null);
    setEvents([]);
    setRework(null);
    fieldRef.current?.focus();
  };

  /** The next poll reports the job as `cancelled`, which is the screen that explains it. */
  const stop = () => {
    if (job) void fetch(`/api/goofs/${job.id}`, { method: "DELETE" });
  };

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

  if (rework) {
    return (
      <>
        <ScenarioDraft
          key="rework"
          rows={rework.scenarios.map((scenario) => ({ ...scenario, edited: false }))}
          problems={rework.problems}
          onApprove={(approved) =>
            void submit(rework.description, rework.overridden, approved)
          }
        />
        <button type="button" className="btn-quiet" onClick={() => reopen(rework.description)}>
          Change the description instead
        </button>
      </>
    );
  }

  if (job) {
    const scenarios = job.scenarios ?? [];
    return (
      <>
        <RunView
          job={job}
          events={events}
          onStop={stop}
          onEdit={() => reopen(job.description)}
          onOverride={() => void submit(job.description, true)}
          onNarrow={reopen}
          onRework={() =>
            setRework({
              description: job.description,
              overridden: job.overridden === true,
              scenarios,
              problems: (job.failingScenarios ?? [])
                .map((text) => ({
                  index: scenarios.findIndex((scenario) => scenario.text === text),
                  reason:
                    "The goof could not get this one right, even after correcting itself." +
                    " Reword it so it is easier to pin down, or clear it to take it out.",
                }))
                .filter((problem) => problem.index >= 0),
            })
          }
        />
        {job.status === "scenarios" && job.scenarios ? (
          <ScenarioDraft
            // Remounted per job, so the second pass coming back with a sentence to fix reloads
            // the list rather than editing the one the streamer already submitted.
            key={job.id}
            rows={scenarios.map((scenario) => ({ ...scenario, edited: false }))}
            problems={job.scenarioProblems ?? []}
            onApprove={(approved) =>
              void submit(job.description, job.overridden === true, approved)
            }
          />
        ) : null}
      </>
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
      />
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={description.trim().length === 0}
          onClick={() => void submit(description)}
        >
          Build it
        </button>
        <button
          type="button"
          className="btn-quiet"
          onClick={() => {
            setDescription(context.placeholder);
            fieldRef.current?.focus();
          }}
        >
          Try an example
        </button>
      </div>

      {error ? <p className="error">{error}</p> : null}

      {context.provider.real ? null : (
        <p className="error">
          No AI vendor is configured, so nothing can be generated yet. Set <code>LLM_PROVIDER</code>{" "}
          and its key, then check it with <code>llm-probe</code>.
        </p>
      )}
    </section>
  );
}

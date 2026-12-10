"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CreateContext,
  PickedId,
  RunEvent,
  RunJob,
  ScenarioProblem,
  SubmittedScenario,
} from "@goofs/types";
import { ALWAYS_ON, DEFAULT_PICKED, PICKABLE } from "@/lib/integrations";
import { RunView } from "./RunView";
import { ScenarioDraft } from "./ScenarioDraft";

const POLL_MS = 2000;

/** The shape of a description that works, without being one of the seeded examples the pills carry. */
const PLACEHOLDER = "What viewers type, what appears on stream, what it sounds like";

/** A question, so the page's heading is not the sidebar CTA's own words. */
const HEADLINE = "What would you like on your channel?";

export function MakeGoof({ context }: { context: CreateContext | null }) {
  const [description, setDescription] = useState("");
  const [picked, setPicked] = useState<PickedId[]>([...DEFAULT_PICKED]);
  const [job, setJob] = useState<RunJob | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  /** A failed run, back at the sentences so a failing one can be reworded or taken out. */
  const [reworking, setReworking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  /**
   * `override` is only ever true on a resubmit past a triage refusal. That resubmit must send the
   * description the refusal was about, not whatever is in the box by then.
   */
  const submit = useCallback(
    async (text: string, override = false, scenarios: SubmittedScenario[] = []) => {
      setError(null);
      setPending(true);
      try {
        const res = await fetch("/api/goofs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ description: text, override, scenarios, picked }),
        });
        const body = (await res.json()) as { ok: boolean; job?: RunJob; error?: string };
        if (!res.ok || !body.job) {
          setError(body.error ?? "Could not start generating.");
          return;
        }
        setJob(body.job);
        setEvents([]);
        setReworking(false);
      } catch {
        setError("Could not reach the factory. It may have restarted — try again.");
      } finally {
        setPending(false);
      }
    },
    [picked]
  );

  const jobId = job?.id;
  const running = job?.status === "running";

  useEffect(() => {
    if (!running || jobId === undefined) return;

    let cancelled = false;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/goofs/${jobId}`);
      const body = (await res.json()) as { ok: boolean; job?: RunJob; events?: RunEvent[]; error?: string };
      if (cancelled) return;

      if (!res.ok || !body.job) {
        // A 404 is usually the runtime having restarted under `tsx watch`, which loses the jobs it
        // held in memory. Nothing is recoverable, so say so rather than poll forever.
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
    setReworking(false);
    fieldRef.current?.focus();
  };

  /** The next poll reports the job as `cancelled`, which is the screen that explains it. */
  const stop = () => {
    if (job) void fetch(`/api/goofs/${job.id}`, { method: "DELETE" });
  };

  if (!context) {
    return (
      <div className="goof-hero">
        <h1 className="goof-hero__title">{HEADLINE}</h1>
        <p className="error" role="alert">
          The factory is not reachable right now, so nothing can be built.
        </p>
        <button type="button" className="btn-quiet" onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    );
  }

  if (job && (job.status === "scenarios" || reworking)) {
    return (
      <>
        {error ? <p className="error" role="alert">{error}</p> : null}
        <ScenarioDraft
          // Remounted per job, so the second pass coming back with a sentence to fix reloads the
          // list rather than editing the one the streamer already submitted.
          key={reworking ? "rework" : job.id}
          rows={(job.scenarios ?? []).map((scenario) => ({ ...scenario, edited: false }))}
          problems={reworking ? failingProblems(job) : (job.scenarioProblems ?? [])}
          onApprove={(approved) => void submit(job.description, job.overridden === true, approved)}
        />
        <button type="button" className="btn-quiet" onClick={() => reopen(job.description)}>
          Change the description instead
        </button>
      </>
    );
  }

  if (job) {
    return (
      <>
        {error ? <p className="error" role="alert">{error}</p> : null}
        <RunView
          job={job}
          events={events}
          onStop={stop}
          onEdit={() => reopen(job.description)}
          onOverride={() => void submit(job.description, true)}
          onNarrow={reopen}
          onRework={() => setReworking(true)}
          onMakeAnother={() => reopen("")}
        />
      </>
    );
  }

  return (
    <div className="goof-hero">
      <h1 className="goof-hero__title">{HEADLINE}</h1>
      <p className="goof-hero__subtitle">
        Describe the overlay you want on stream. We build it, test it, and hand you a panel.
      </p>

      <form
        className="goof-hero__tray"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(description);
        }}
      >
        <div className="goof-hero__card">
          <textarea
            ref={fieldRef}
            className="goof-hero__field"
            rows={3}
            value={description}
            placeholder={PLACEHOLDER}
            aria-label="Describe the goof you want"
            onChange={(event) => setDescription(event.target.value)}
          />
          <div className="goof-hero__foot">
            <button
              type="submit"
              className="goof-hero__submit"
              aria-label={pending ? "Building it" : "Build it"}
              disabled={description.trim().length === 0 || pending || !context.provider.real}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
              </svg>
            </button>
          </div>
        </div>

        <section className="goof-hero__integrations" aria-labelledby="goof-integrations-label">
          <h2 className="goof-hero__integrations-label" id="goof-integrations-label">
            Available integrations
          </h2>
          <ul className="goof-hero__integration-list">
            {ALWAYS_ON.map((reachable) => (
              <li key={reachable.name}>
                <span className="goof-hero__integration">
                  <IntegrationMark icon={reachable.icon} />
                  <span className="goof-hero__integration-text">
                    <span className="goof-hero__integration-name">{reachable.name}</span>
                    <span className="goof-hero__integration-blurb">{reachable.blurb}</span>
                  </span>
                  <span className="goof-hero__integration-state">Included</span>
                </span>
              </li>
            ))}
          </ul>
          <ul
            className="goof-hero__integration-list"
            role="radiogroup"
            aria-labelledby="goof-integrations-label"
          >
            {PICKABLE.map((reachable) => (
              <li key={reachable.id}>
                <label className="goof-hero__integration is-pick">
                  <input
                    type="radio"
                    name="picked"
                    value={reachable.id}
                    checked={picked.includes(reachable.id)}
                    onChange={() => setPicked([reachable.id])}
                  />
                  <IntegrationMark icon={reachable.icon} />
                  <span className="goof-hero__integration-text">
                    <span className="goof-hero__integration-name">{reachable.name}</span>
                    <span className="goof-hero__integration-blurb">{reachable.blurb}</span>
                  </span>
                  <span className="goof-hero__integration-radio" aria-hidden="true" />
                </label>
              </li>
            ))}
          </ul>
        </section>
      </form>

      <div className="goof-hero__starters" role="group" aria-label="Start from an example">
        {context.examples.map((example) => (
          <button
            key={example.name}
            type="button"
            className="goof-hero__starter"
            onClick={() => {
              setDescription(example.description);
              fieldRef.current?.focus();
            }}
          >
            {example.name}
          </button>
        ))}
      </div>

      {error ? <p className="error" role="alert">{error}</p> : null}

      {context.provider.real ? null : (
        <p className="error">
          No AI vendor is configured, so nothing can be generated yet.
        </p>
      )}
    </div>
  );
}

/** The mark: one 24x24 path, in the page's own ink. */
function IntegrationMark({ icon }: { icon: string }) {
  return (
    <span className="goof-hero__integration-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false">
        <path d={icon} />
      </svg>
    </span>
  );
}

/** The sentences the run could not satisfy, as verdicts on the sentences themselves. */
function failingProblems(job: RunJob): ScenarioProblem[] {
  const scenarios = job.scenarios ?? [];
  return (job.failingScenarios ?? [])
    .map((text) => ({
      index: scenarios.findIndex((scenario) => scenario.text === text),
      reason:
        "The goof could not get this one right, even after correcting itself. Reword it so it is" +
        " easier to pin down, or clear it to take it out.",
    }))
    .filter((problem) => problem.index >= 0);
}

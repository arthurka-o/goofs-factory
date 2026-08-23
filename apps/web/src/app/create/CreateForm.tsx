"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { CreateContext, GenerationJob, GenerationPhase } from "@goofs/types";

/**
 * Step 1 of [the creation flow](../../../../../docs/Goof%20Creation%20Flow.md): one field, and
 * three things around it that are deliberately not a form.
 *
 * The screen may say what exists; it may not ask what the streamer needs. Every affordance
 * below is information — nothing here is clickable into the description, nothing is ticked,
 * and there is no capability picker. Asking a streamer to assemble their bit out of primitives
 * is the modelling they came here to avoid, and a list of five checkboxes reliably produces
 * descriptions that are those five checkboxes recombined.
 */

/** Polled while a generation runs. Slow enough to be free, fast enough to feel attached. */
const POLL_MS = 2000;

interface Props {
  context: CreateContext;
}

export default function CreateForm({ context }: Props) {
  const router = useRouter();
  const [description, setDescription] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [job, setJob] = useState<GenerationJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  const running = job?.status === "running";

  const submit = useCallback(async () => {
    setError(null);
    setConfirming(false);

    const res = await fetch("/api/goofs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ description }),
    });
    const body = (await res.json()) as { ok: boolean; job?: GenerationJob; error?: string };

    if (!res.ok || !body.job) {
      setError(body.error ?? "Could not start generating.");
      return;
    }
    setJob(body.job);
  }, [description]);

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
      const body = (await res.json()) as { ok: boolean; job?: GenerationJob; error?: string };
      if (cancelled) return;

      if (!res.ok || !body.job) {
        // A 404 is usually the runtime having restarted under `tsx watch`, which loses jobs
        // held in memory. Nothing is recoverable, so say so rather than polling forever.
        setError(body.error ?? "Lost track of that generation.");
        setJob(null);
        return;
      }

      setJob(body.job);
      if (body.job.status === "done" && body.job.instanceId) {
        router.push(`/control/${body.job.instanceId}`);
      }
    }, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [running, job, router]);

  function startFromExample() {
    setDescription(context.placeholder);
    fieldRef.current?.focus();
  }

  if (job && job.status !== "done") {
    return (
      <GenerationProgress
        job={job}
        onEdit={() => {
          setDescription(job.description);
          setJob(null);
        }}
      />
    );
  }

  return (
    <>
      <section className="card">
        <div className="card-head">
          <strong>What a goof can do</strong>
        </div>
        <div className="card-body">
          <ul className="affordances">
            <li>Watch what viewers type in chat, and react to it.</li>
            <li>Speak out loud, in a voice you pick.</li>
            <li>Put a question to an AI and use the answer.</li>
            <li>Keep a list of viewers who opted in by typing a command.</li>
            <li>Show graphics on your stream, and give you buttons to press.</li>
          </ul>
          {/*
            Stated because the alternative is a streamer finding out on stream. `stats` is a
            declared capability with nothing behind it and audio has no control kind at all, so
            a description needing either produces a goof that cannot do the thing it was asked
            for. The list above is what is wired, not what is designed.
          */}
          <p className="muted hint">
            Not yet: playing your own sounds or clips, and anything that needs to know how many
            people are watching. A goof can also post in your chat under your name — that part
            works, but has never been run on a real channel, so treat it as untested.
          </p>
        </div>
      </section>

      <section className="field">
        <span>Describe your goof</span>
        <textarea
          ref={fieldRef}
          rows={5}
          value={description}
          placeholder={context.placeholder}
          onChange={(event) => setDescription(event.target.value)}
          disabled={running}
        />
        <div className="row">
          <button type="button" className="btn-quiet" onClick={startFromExample}>
            Start from this
          </button>
          <span className="muted">
            Placeholder text is not submitted — this fills the box for real.
          </span>
        </div>
      </section>

      {/*
        Collapsed, because a panel that must be read before writing is a form with extra steps.
        Each hint is a question the flow would otherwise have to ask, and the measure of one
        landing is a clarifying round that stops being necessary.
      */}
      <details>
        <summary>What makes a description work</summary>
        <ul className="affordances">
          <li>Say what happens before anyone has joined in.</li>
          <li>Say what viewers type, and what it does.</li>
          <li>Say what you want to be able to press while it runs.</li>
        </ul>
      </details>

      {error ? <p className="error">{error}</p> : null}

      {!context.provider.real ? (
        <p className="error">
          No AI vendor is configured, so nothing can be generated yet. Set <code>LLM_PROVIDER</code>{" "}
          and its key, then check it with <code>llm-probe</code>.
        </p>
      ) : confirming ? (
        <section className="card">
          <div className="card-head">
            <strong>This costs real money</strong>
          </div>
          <div className="card-body">
            <p>
              Writing this goof calls <code>{context.provider.name}</code> /{" "}
              <code>{context.provider.model}</code>, up to four times if it needs correcting.
              You are billed by the vendor for every one of those.
            </p>
            <div className="row">
              <button type="button" onClick={submit}>
                Yes — build it
              </button>
              <button type="button" className="btn-quiet" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          </div>
        </section>
      ) : (
        <div className="row">
          <button
            type="button"
            disabled={description.trim().length === 0}
            onClick={() => setConfirming(true)}
          >
            Build this goof
          </button>
          <span className="muted">
            Calls <code>{context.provider.model}</code> — you will be asked to confirm.
          </span>
        </div>
      )}
    </>
  );
}

/**
 * What a generation looks like while it happens, and what is left of it when it fails.
 *
 * Rounds are shown as they land rather than behind one spinner, because a repair round is the
 * honest unit of what is going on: a goof that needed three rounds and one that needed none
 * are both "generated" and mean opposite things. It is also the only signal that anything is
 * still happening during a minute of silence.
 */
const PHASE_LABEL: Record<GenerationPhase, string> = {
  writing: "Writing the code",
  fixing: "Fixing what was wrong",
  checking: "Checking it compiles",
  testing: "Running its own tests",
  compiling: "Building it for the overlay",
};

/** Ticks the elapsed clock, so a long phase visibly progresses instead of appearing stuck. */
function useElapsed(since: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return Math.max(0, Math.round((now - since) / 1000));
}

function GenerationProgress({ job, onEdit }: { job: GenerationJob; onEdit: () => void }) {
  const failed = job.status === "failed";
  const elapsed = useElapsed(job.startedAt, !failed);
  const spent = job.rounds.reduce(
    (sum, round) => sum + round.inputTokens + round.outputTokens,
    0
  );

  return (
    <>
      <section className="card">
        <div className="card-head">
          <strong>{failed ? "That did not work" : "Writing your goof"}</strong>
          <span className="muted">{job.description}</span>
        </div>
        <div className="card-body">
          {/*
            The three facts a wait needs: what is happening, how far through the budget it is,
            and that time is passing. A model call is tens of seconds and `onAttempt` only fires
            once a whole round is over, so without the phase this panel spent a minute at a time
            saying nothing — which reads as broken rather than as busy.
          */}
          {!failed ? (
            <p>
              <strong>{job.phase ? PHASE_LABEL[job.phase] : "Getting started"}</strong>
              {" — "}
              round {job.round} of {job.maxRounds}, {elapsed}s
              {spent > 0 ? `, ${spent.toLocaleString()} tokens so far` : ""}
            </p>
          ) : null}

          {job.rounds.length === 0 ? (
            <p className="muted">
              The first round is the slow one — it writes the whole goof from scratch.
            </p>
          ) : (
            <ol className="affordances">
              {job.rounds.map((round) => (
                <li key={round.round}>
                  {round.round === 1 ? "Wrote it" : `Fixed it (round ${round.round})`} —{" "}
                  {round.problems.length === 0
                    ? "everything checks out"
                    : `${round.problems.length} problem${round.problems.length === 1 ? "" : "s"} to fix`}
                  <span className="muted">
                    {" "}
                    ({(round.inputTokens + round.outputTokens).toLocaleString()} tokens)
                  </span>
                </li>
              ))}
            </ol>
          )}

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
          ) : null}
        </div>
      </section>
    </>
  );
}

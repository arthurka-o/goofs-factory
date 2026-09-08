"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  CreateContext,
  GenerationJob,
  GenerationPhase,
  Scenario,
  ScenarioProblem,
  SubmittedScenario,
  TriageReport,
} from "@goofs/types";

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
  /** Carried over from the home page's describe box. */
  initialDescription?: string;
}

/**
 * A generation that gave up, on its way back to the review screen: the approved sentences,
 * which of them the goof could not satisfy, and whether this build was an override — all
 * carried across because the failed job is about to be discarded.
 */
interface Rework {
  description: string;
  overridden: boolean;
  scenarios: Scenario[];
  problems: ScenarioProblem[];
}

export default function CreateForm({ context, initialDescription }: Props) {
  const router = useRouter();
  const [description, setDescription] = useState(initialDescription ?? "");
  const [confirming, setConfirming] = useState(false);
  const [job, setJob] = useState<GenerationJob | null>(null);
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
      setError(null);
      setConfirming(false);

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
    },
    [context.platforms.default]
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

  const reopen = (text: string) => {
    setDescription(text);
    setJob(null);
    setReworking(null);
    fieldRef.current?.focus();
  };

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
    return <GenerationProgress job={job} onEdit={() => reopen(job.description)} />;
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
            <li>
              React to your Twitch stream — the viewer count, going live or offline, raids,
              follows, subs and cheers.
            </li>
          </ul>
          {/*
            Stated because the alternative is a streamer finding out on stream. The list above
            is what is wired, not what is designed.
          */}
          <p className="muted hint">
            Not yet: playing your own sounds or clips on the goof&rsquo;s own initiative, and
            Twitch channel points, predictions, polls or hype trains. A goof can also post in
            your chat under your name — that part works, but has never been run on a real
            channel, so treat it as untested.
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
              <button type="button" onClick={() => void submit(description)}>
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
  triaging: "Checking we can build it",
  drafting: "Working out what it would do",
  specifying: "Writing the checks it has to pass",
  writing: "Writing the code",
  revising: "Making the change",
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
        <span className="muted">{job.description}</span>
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
        <p className="muted hint">
          Rewording sends you back to the list of what it would do, with{" "}
          {failing.length === 1 ? "that sentence" : "those sentences"} marked. A shorter, more
          concrete sentence is usually what unblocks it.
        </p>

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
 *
 * Nothing here says "we'll add it later". Parking a request is not a promise, and no row is
 * even stored yet — the request log is still to come.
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
        <span className="muted">{description}</span>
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

        {report.overridable && report.outcome !== "partial" ? (
          <p className="muted hint">
            Building it anyway spends the same money as any other generation, and it will
            probably come back missing the part we said we couldn&rsquo;t do.
          </p>
        ) : null}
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
 *
 * A parked sentence shows its verdict **inline, and the rest still submit**. Losing one
 * scenario should not lose the goof, and by this point the streamer has one in progress rather
 * than a description in a box — which is why this is not the wall that `TriageBlocked` is.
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

  const remove = (key: string) => {
    setRows((current) => current.filter((row) => row.key !== key));
  };

  const add = () => {
    setRows((current) => [
      ...current,
      { text: "", outward: false, edited: true, key: `new-${Date.now()}` },
    ]);
  };

  const approved = rows
    .filter((row) => row.text.trim().length > 0)
    .map(({ text, outward, edited }) => ({ text: text.trim(), outward, edited }));

  return (
    <section className="card">
      <div className="card-head">
        <strong>Here is what it would do</strong>
        <span className="muted">{description}</span>
      </div>
      <div className="card-body">
        <p>
          Read these before it gets built. Change anything that is not what you meant — this is
          the last point where fixing it is free.
        </p>

        <ul className="scenarios">
          {rows.map((row) => (
            <li key={row.key} className={row.problem ? "scenario parked" : "scenario"}>
              <textarea
                rows={2}
                value={row.text}
                onChange={(event) => update(row.key, event.target.value)}
                placeholder="Say what should happen, in your own words."
              />
              <div className="row">
                {/*
                  Stated rather than assumed, because the one near miss this flow has had was
                  exactly this: a goof announced every pick in its streamer's channel and nobody
                  noticed until they asked why it was talking for them.
                */}
                {row.outward ? (
                  <span className="badge">posts in your chat</span>
                ) : null}
                <button type="button" className="btn-quiet" onClick={() => remove(row.key)}>
                  Remove
                </button>
              </div>
              {row.problem ? (
                <p className="hint">
                  {row.problem.reason}
                  {row.problem.missing ? (
                    <>
                      {" "}
                      What the platform has no way to do:{" "}
                      <strong>{row.problem.missing}</strong>.
                    </>
                  ) : null}{" "}
                  Reword it, remove it, or leave it as it is to build it anyway.
                </p>
              ) : null}
            </li>
          ))}
        </ul>

        <div className="row">
          <button type="button" className="btn-quiet" onClick={add}>
            Add a sentence
          </button>
        </div>

        <div className="row hint">
          <button
            type="button"
            disabled={approved.length === 0}
            onClick={() => onApprove(approved)}
          >
            Build this
          </button>
          <button type="button" className="btn-quiet" onClick={onEdit}>
            Change the description
          </button>
        </div>
        <p className="muted hint">
          Each of these becomes a test the goof has to pass, named in these words — so if one
          of them breaks later, that is what you will be told.
        </p>
      </div>
    </section>
  );
}

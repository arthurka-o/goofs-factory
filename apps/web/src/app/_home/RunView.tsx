"use client";

import type { ReactNode } from "react";
import type { Problem, RunEvent, RunJob, RunJobStatus, RunStatus, StageName } from "@goofs/types";

/**
 * The run, as the streamer sees it: the events in the order the runtime wrote them, then
 * whatever the job settled as.
 *
 * Nothing here infers what happened. A tool call is the row the call event describes and the
 * row the result event describes; a problem is the problem the event carries. The old timeline
 * rebuilt all of that from tool names and row order, which is what made it 366 lines of
 * guessing and wrong in the places nobody looked.
 *
 * Hook-free on purpose: a screen that is a pure function of the run can be read without a
 * renderer, and the tests read it that way.
 */

/** A streamer reads this many problems. The job and the model see the whole list. */
const MAX_PROBLEMS = 6;

const STAGE_LABEL: Record<StageName | "patch", string> = {
  triage: "Checked we can build it",
  scenarios: "Worked out what it would do",
  "triage-scenarios": "Checked the sentences you changed",
  tests: "Wrote its tests",
  bundle: "Wrote the bundle",
  changelog: "Wrote the version note",
  patch: "Fixing it",
};

const HEADLINE: Record<RunJobStatus, string> = {
  running: "Working on it",
  scenarios: "Check this before we build it",
  blocked: "Stopped at the gate",
  done: "Built",
  failed: "Did not work",
  cancelled: "Stopped",
};

export interface RunViewProps {
  job: RunJob;
  events: RunEvent[];
  onStop?: () => void;
  /** Back to the description box, with what they typed still in it. */
  onEdit?: () => void;
  /** "Build it anyway", on a refusal that says it can be overridden. */
  onOverride?: () => void;
  /** "Use that instead": triage's narrower description goes in the box, not to the model. */
  onNarrow?: (text: string) => void;
  /** "Reword and try again": back to the sentences, with the failing ones marked. */
  onRework?: () => void;
}

export function RunView({ job, events, onStop, onEdit, onOverride, onNarrow, onRework }: RunViewProps) {
  const chatDone = job.kind === "chat" && job.status === "done";

  return (
    <section className="gt">
      <header className="gt-head">
        <div className="gt-head-title">
          <strong>
            {chatDone
              ? job.result?.version
                ? `Version ${job.result.version} is ready`
                : "Answered — nothing changed"
              : HEADLINE[job.status]}
          </strong>
        </div>
        <div className="gt-head-desc">{job.description}</div>
      </header>

      <div className="gt-body">
        <div className="gt-steps">
          {events.map((event, index) => (
            <EventRow key={index} event={event} />
          ))}
        </div>

        {job.status === "running" && onStop ? (
          <div className="row">
            <button type="button" onClick={onStop}>
              Stop
            </button>
          </div>
        ) : null}

        {job.status === "blocked" && job.triage ? (
          <TriageCard
            report={job.triage}
            {...(onEdit ? { onEdit } : {})}
            {...(onOverride ? { onOverride } : {})}
            {...(onNarrow ? { onNarrow } : {})}
          />
        ) : null}

        {job.status === "done" ? <DoneCard job={job} /> : null}

        {job.status === "failed" ? (
          <FailedCard
            job={job}
            {...(onEdit ? { onEdit } : {})}
            {...(onRework ? { onRework } : {})}
          />
        ) : null}

        {job.status === "cancelled" ? (
          <Card glyph="⏸">
            <strong>Stopped.</strong>
            <p>Nothing was built, and your description is still here to change.</p>
            {onEdit ? (
              <button type="button" className="btn-quiet" onClick={onEdit}>
                Edit and try again
              </button>
            ) : null}
          </Card>
        ) : null}
      </div>
    </section>
  );
}

function EventRow({ event }: { event: RunEvent }) {
  switch (event.kind) {
    case "stage":
      return (
        <Row
          state={rowState(event.status)}
          label={STAGE_LABEL[event.stage]}
          {...(event.note ? { detail: event.note } : {})}
          {...(event.usage?.latencyMs !== undefined ? { ms: event.usage.latencyMs } : {})}
        />
      );
    case "turn":
      return (
        <Row
          state={rowState(event.status)}
          label={event.turn > 1 ? `Fixing it (round ${event.turn})` : "Fixing it"}
          {...(event.usage?.latencyMs !== undefined ? { ms: event.usage.latencyMs } : {})}
        />
      );
    case "tool":
      return <ToolRow event={event} />;
    case "problems":
      return (
        <Problems
          title={event.source === "tests" ? "What its tests said" : "What the checks said"}
          problems={event.problems}
        />
      );
    case "retry":
      return <Row state="done" label={`${STAGE_LABEL[event.stage]} — asked again`} detail={event.reason} />;
    case "error":
      return (
        <div className="gt-problems">
          <div className="gt-problems-head">
            {STAGE_LABEL[event.stage]}: {event.message}
          </div>
          {/* The only evidence of why a prompt is failing, so it is worth keeping verbatim. */}
          {event.text ? (
            <details>
              <summary>What the model actually said</summary>
              <pre>{event.text}</pre>
            </details>
          ) : null}
        </div>
      );
    default:
      // A message is the visible chat, which the chat view renders from `GET /chat`. In a
      // build the same event carries the repair prompt, which is not the streamer's to read.
      return null;
  }
}

function ToolRow({ event }: { event: Extract<RunEvent, { kind: "tool" }> }) {
  const call = event.phase === "call";
  const ok = event.phase === "result" && event.ok;
  return (
    <div className={`gt-step${!call && !ok ? " gt-step-failed" : ""}`}>
      <span className="gt-step-glyph" aria-hidden>
        {call ? "⌬" : ok ? "✓" : "✗"}
      </span>
      <span className="gt-step-kind">{event.name}</span>
      <span className="gt-step-what" title={call ? undefined : event.error}>
        {call
          ? whatFor(event.args)
          : ok
            ? (event.result ?? "")
            : (event.error ?? "it failed")}
      </span>
      {call ? null : <span className="gt-step-time">{formatMs(event.ms)}</span>}
    </div>
  );
}

/** The one thing about a call a streamer would want: which file, or which names. */
function whatFor(args: unknown): string {
  if (typeof args !== "object" || args === null) return "";
  const { file, path, names } = args as { file?: unknown; path?: unknown; names?: unknown };
  if (typeof file === "string") return file;
  if (typeof path === "string") return path;
  if (Array.isArray(names)) return names.length === 1 ? String(names[0]) : `${names.length} names`;
  return "";
}

type RowState = "done" | "active" | "pending" | "failed";

function rowState(status: RunStatus): RowState {
  if (status === "started") return "active";
  if (status === "ok") return "done";
  if (status === "skipped" || status === "cancelled") return "pending";
  return "failed";
}

function Row({
  state,
  label,
  detail,
  ms,
}: {
  state: RowState;
  label: string;
  detail?: string;
  ms?: number;
}) {
  return (
    // `gt-step-failed` is the one red the stylesheet already has; a row uses it for the same
    // reason a step does.
    <div className={`gt-row gt-row-pre gt-row-${state}${state === "failed" ? " gt-step-failed" : ""}`}>
      <span className="gt-glyph" aria-hidden>
        {state === "active" ? (
          <span className="gt-spinner">
            <span />
          </span>
        ) : state === "done" ? (
          "✓"
        ) : state === "failed" ? (
          "✗"
        ) : (
          "·"
        )}
      </span>
      <span className="gt-row-label">{label}</span>
      {detail ? <span className="gt-row-detail">— {detail}</span> : null}
      {ms !== undefined ? <span className="gt-row-time">{formatMs(ms)}</span> : null}
    </div>
  );
}

function Problems({ title, problems }: { title: string; problems: Problem[] }) {
  if (problems.length === 0) return null;
  const shown = problems.slice(0, MAX_PROBLEMS);
  return (
    <div className="gt-problems">
      <div className="gt-problems-head">{title}</div>
      <ul>
        {shown.map((problem, index) => (
          <li key={index}>
            {problem.file ? `${problem.file}${problem.line > 0 ? `:${problem.line}` : ""}: ` : ""}
            {problem.message}
          </li>
        ))}
      </ul>
      {problems.length > shown.length ? (
        <p className="muted">…and {problems.length - shown.length} more.</p>
      ) : null}
    </div>
  );
}

/**
 * A description that did not get past triage, and what the streamer can do about it.
 *
 * The three outcomes read differently on purpose. *We cannot build this* names a missing
 * capability and keeps the streamer's last word — a wrong no is the expensive mistake this gate
 * can make. *We will not build this* has no such button: an override the streamer controls is
 * not a policy. And a partial yes is a proposal, not a decision — it puts the narrower
 * description in the box for them to read, rather than quietly building something smaller.
 */
function TriageCard({
  report,
  onEdit,
  onNarrow,
  onOverride,
}: {
  report: NonNullable<RunJob["triage"]>;
  onEdit?: () => void;
  onNarrow?: (text: string) => void;
  onOverride?: () => void;
}) {
  const partial = report.outcome === "partial";
  return (
    <Card glyph="!" tone="failed">
      <strong>
        {partial
          ? "Most of this we can build"
          : report.outcome === "will_not_build"
            ? "We won't build this one"
            : "We can't build this yet"}
      </strong>
      <p>{report.reason}</p>
      {report.missing ? (
        <p className="hint">
          What the platform has no way to do: <strong>{report.missing}</strong>.
        </p>
      ) : null}
      {partial && report.dropped ? (
        <p className="hint">
          The part we can&rsquo;t do: <strong>{report.dropped}</strong>
        </p>
      ) : null}
      {partial && report.buildable ? (
        <>
          <p className="muted">Here is what would get built instead:</p>
          <pre>{report.buildable}</pre>
        </>
      ) : null}
      <div className="row">
        {partial && report.buildable && onNarrow ? (
          <button type="button" onClick={() => onNarrow(report.buildable!)}>
            Use that instead
          </button>
        ) : null}
        {onEdit ? (
          <button type="button" className="btn-quiet" onClick={onEdit}>
            Edit and try again
          </button>
        ) : null}
        {report.overridable && !partial && onOverride ? (
          <button type="button" className="btn-quiet" onClick={onOverride}>
            Build it anyway
          </button>
        ) : null}
      </div>
    </Card>
  );
}

function DoneCard({ job }: { job: RunJob }) {
  const result = job.result;
  if (job.kind === "chat") {
    return (
      <Card glyph="✓" tone="done">
        <strong>
          {result?.version ? `Version ${result.version} is ready.` : "Answered — nothing changed."}
        </strong>
        {result?.version ? <p>Switch to it below to put it on stream.</p> : null}
        {result?.changelog?.length ? (
          <ul className="version-changelog">
            {result.changelog.map((line, index) => (
              <li key={index} className="muted">
                {line}
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
    );
  }

  return (
    <Card glyph="✓" tone="done">
      <strong>Built — {result?.name}.</strong>
      {result?.summary ? <p>{result.summary}</p> : null}
      {job.caveats?.length ? (
        <>
          <p className="muted">What it does not do:</p>
          <ul>
            {job.caveats.map((caveat, index) => (
              <li key={index}>{caveat}</li>
            ))}
          </ul>
        </>
      ) : null}
      <p>Installed on your overlay.</p>
      {result?.instanceId ? (
        <a className="primary" href={`/control/${result.instanceId}`}>
          Open in panel
        </a>
      ) : null}
    </Card>
  );
}

/**
 * A run that gave up. `job.problems` is written so a model can locate what to fix, and a
 * streamer cannot act on "logic.test.ts:0: …" — so the sentences their own tests could not
 * satisfy are the headline, and the problems are the detail underneath.
 *
 * A run with no failing sentence is a stuck one: the same problems came back every round, and
 * the cause is a test no bundle could satisfy. There is nothing to reword there, and offering
 * it would send the streamer chasing a defect that survives the reword unchanged.
 */
function FailedCard({
  job,
  onEdit,
  onRework,
}: {
  job: RunJob;
  onEdit?: () => void;
  onRework?: () => void;
}) {
  const failing = job.failingScenarios ?? [];
  return (
    <Card glyph="✗" tone="failed">
      <strong>{failing.length > 0 ? "It couldn’t get this right" : "This one did not work"}</strong>
      {job.error ? <p>{job.error}</p> : null}
      {failing.length > 0 ? (
        <>
          <p>
            The goof was written and corrected, and still could not do{" "}
            {failing.length === 1 ? "this" : "these"}:
          </p>
          <ul className="scenarios">
            {failing.map((text) => (
              <li className="scenario parked" key={text}>
                {text}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>
          Every attempt came back with the same problems, and none of them trace back to one of
          your sentences — so rewording will not help. Describe it differently.
        </p>
      )}
      <div className="row">
        {failing.length > 0 && onRework ? (
          <button type="button" onClick={onRework}>
            Reword and try again
          </button>
        ) : null}
        {onEdit ? (
          <button type="button" className="btn-quiet" onClick={onEdit}>
            Change the description instead
          </button>
        ) : null}
      </div>
      <Problems title="What the checks said" problems={job.problems ?? []} />
    </Card>
  );
}

function Card({
  glyph,
  tone,
  children,
}: {
  glyph: string;
  tone?: "done" | "failed";
  children: ReactNode;
}) {
  return (
    <aside className={`gt-pause${tone ? ` gt-pause-${tone}` : ""}`}>
      <div className="gt-pause-icon" aria-hidden>
        {glyph}
      </div>
      <div className="gt-pause-body">{children}</div>
    </aside>
  );
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

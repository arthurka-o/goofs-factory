import Link from "next/link";
import { notFound } from "next/navigation";
import type { GenerationEventRow } from "@goofs/db";
import type { TriageEventPayload } from "@goofs/types";
import { PageHead, Where } from "../../parts";
import {
  classifyTriage,
  EVENT_LABEL,
  loadRun,
  OUTCOME_LABEL,
  TRIAGE_CLASS_LABEL,
} from "../data";
import { DeleteRunButton } from "./DeleteRunButton";

/**
 * One run, as an ordered event stream. This is the concrete "read one back" that
 * `docs/STATUS.md` describes doing by hand with `better-sqlite3` — and the shape a
 * streamer-facing "why did my goof come out like this" screen will later render from.
 */

export const dynamic = "force-dynamic";

const when = (iso: string) => new Date(iso).toISOString().slice(0, 19).replace("T", " ");

export default async function RunDetailPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  const { runId } = await params;
  const detail = loadRun(runId);
  if (!detail) notFound();
  const { run, events, tokens } = detail;
  const triage = events.find((e) => e.kind === "triage");
  const triageClass = triage
    ? classifyTriage(triage.status, triage.payload as TriageEventPayload | null)
    : null;

  return (
    <>
      <PageHead
        eyebrow="Request log"
        title={run.redactedAt ? "Run — words redacted" : run.description}
        lede={
          run.redactedAt
            ? `Redacted ${when(run.redactedAt)} — the streamer's words were stripped after the retention window; the envelope below is what stays.`
            : "The whole stream, oldest first. Round and compile events carry the bundle they wrote."
        }
      />

      <section className="dev-sec">
        <div className="dev-inst">
          <dl>
            <div>
              <dt>run id</dt>
              <dd>
                <code>{run.id}</code>
              </dd>
            </div>
            <div>
              <dt>streamer</dt>
              <dd>
                <code>{run.streamerId}</code>
              </dd>
            </div>
            <div>
              <dt>origin</dt>
              <dd>{run.origin}</dd>
            </div>
            <div>
              <dt>triage</dt>
              <dd>{triageClass ? TRIAGE_CLASS_LABEL[triageClass] : "—"}</dd>
            </div>
            <div>
              <dt>outcome</dt>
              <dd>{run.outcome ? OUTCOME_LABEL[run.outcome] : "still running"}</dd>
            </div>
            <div>
              <dt>tokens</dt>
              <dd>{tokens ? tokens.toLocaleString() : "—"}</dd>
            </div>
            <div>
              <dt>started</dt>
              <dd>{when(run.startedAt)}</dd>
            </div>
            <div>
              <dt>finished</dt>
              <dd>{run.finishedAt ? when(run.finishedAt) : "—"}</dd>
            </div>
            {run.definitionId ? (
              <div>
                <dt>definition</dt>
                <dd>
                  <code>{run.definitionId}</code>
                </dd>
              </div>
            ) : null}
            {run.overridden ? (
              <div>
                <dt>overridden</dt>
                <dd>built past a triage refusal</dd>
              </div>
            ) : null}
          </dl>
          <footer>
            <Link href="/dev/requests">← All runs</Link>
            <DeleteRunButton runId={run.id} />
          </footer>
        </div>
      </section>

      <section className="dev-sec">
        <h2>Events</h2>
        <ol className="rl-events">
          {events.map((event) => (
            <EventRow event={event} key={event.id} />
          ))}
        </ol>
      </section>
    </>
  );
}

function EventRow({ event }: { event: GenerationEventRow }) {
  const label = EVENT_LABEL[event.kind as keyof typeof EVENT_LABEL] ?? event.kind;
  const tokens =
    event.inputTokens !== null || event.outputTokens !== null
      ? `${(event.inputTokens ?? 0).toLocaleString()} in / ${(event.outputTokens ?? 0).toLocaleString()} out`
      : null;

  return (
    <li className={`rl-event rl-event-${event.status}`}>
      <header>
        <span className="dev-step-n">{event.seq}</span>
        <strong>
          {label}
          {event.round ? ` ${event.round}` : ""}
        </strong>
        <span className={`dev-status dev-status-${statusTone(event.status)}`}>
          {event.status}
        </span>
      </header>
      <p className="dev-nav-sub">
        {when(event.createdAt)}
        {event.model ? ` · ${event.model}` : ""}
        {tokens ? ` · ${tokens}` : ""}
        {event.reasoningTokens ? ` · ${event.reasoningTokens.toLocaleString()} thinking` : ""}
        {event.retries ? ` · ${event.retries} retr${event.retries === 1 ? "y" : "ies"}` : ""}
        {event.latencyMs ? ` · ${(event.latencyMs / 1000).toFixed(1)}s` : ""}
      </p>

      {event.payload ? (
        <details>
          <summary>payload</summary>
          <pre className="dev-code">{JSON.stringify(event.payload, null, 2)}</pre>
        </details>
      ) : null}

      {event.files ? (
        <details>
          <summary>bundle ({Object.keys(event.files).length} files)</summary>
          {Object.entries(event.files).map(([path, source]) => (
            <div key={path}>
              <Where>{path}</Where>
              <pre className="dev-code">{source}</pre>
            </div>
          ))}
        </details>
      ) : null}
    </li>
  );
}

function statusTone(status: string): "verified" | "partial" | "written" {
  if (status === "ok") return "verified";
  if (status === "failed" || status === "refused") return "written";
  return "partial";
}

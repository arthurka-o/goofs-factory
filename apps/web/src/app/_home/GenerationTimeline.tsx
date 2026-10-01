"use client";

import { useState, type ReactNode } from "react";
import type {
  GenerationTimelineView,
  RoundView,
  SubmittedScenario,
  ToolStepView,
} from "@goofs/types";
import { ScenarioDraft } from "./ScenarioDraft";
import {
  inFlightRound,
  prefaceState,
  roundPhaseLabel,
  showPreface,
  type PrefaceRowState,
} from "./timeline.steps";

/**
 * The streamer-facing "what is the model doing" panel.
 *
 * One component powers both:
 *   - the live view on `/?s=make` while a generation is running (polling-driven, with
 *     pause/restart/edit actions when the run stops without converging), and
 *   - the read-only view on `/?s=history` (terminal runs are frozen, paused runs still
 *     expose Continue / Restart / Edit).
 *
 * No fetching, no polling, no state of its own beyond local expand/collapse. The caller
 * hands in a `GenerationTimelineView` — built by polling on the live path, or by reading
 * `generation_events` for past runs on the history path.
 *
 * The shape is deliberately OpenCode-shaped: a vertical log where each round is a section,
 * each tool call is a sub-line, reasoning is collapsed by default. Tool output is never
 * shown (the streamer does not need JSDoc dump); the tool name + a one-line `what` + the
 * duration is what they see.
 *
 * Decorators are unicode glyphs rather than real icons; the names map to a real-icon set
 * later without changing the data shape.
 */

const TOOL_GLYPH: Record<ToolStepView["kind"], string> = {
  lookup: "⌬",
  submit_answer: "✓",
};

/**
 * Human-readable labels for the tools the agent calls. After merging the three read
 * tools into one (`lookup`), there are only two kinds left: a read and the terminal
 * answer. The verb is what changes; the *thing* they read (`chat.onMessage`,
 * `ControlDescriptor`, `Stage`) keeps its real name, because that's the part a
 * streamer would want to see when debugging a wrong bundle.
 */
const TOOL_LABEL: Record<ToolStepView["kind"], string> = {
  lookup: "read",
  submit_answer: "submitted bundle",
};

const TERMINATION_LABEL: Record<RoundView["terminated"], string> = {
  answered: "answered",
  // The most common badge there is, and it is not a good thing: this round failed and a
  // later one fixed it. "Repaired" says so without implying the generation is broken.
  repaired: "repaired",
  "budget-exhausted": "budget hit",
  stuck: "stuck on the same shape",
  "type-error": "type error",
  "compile-error": "compile error",
  cancelled: "cancelled",
};

const TERMINATION_TONE: Record<RoundView["terminated"], string> = {
  answered: "ok",
  // Dimmer than `ok` and dimmer than `failed` — it happened, it was dealt with, and it is not
  // where the run ended. `failed` belongs to the round that actually stopped the thing.
  repaired: "repaired",
  "budget-exhausted": "paused",
  stuck: "paused",
  "type-error": "failed",
  "compile-error": "failed",
  cancelled: "failed",
};

interface Props {
  timeline: GenerationTimelineView;
  onContinue?: () => void;
  onRestart?: () => void;
  onEdit?: () => void;
  /** The drafted sentences, when the streamer should be able to change them. */
  onApproveScenarios?: (scenarios: SubmittedScenario[]) => void;
  /** When true, hide the action buttons regardless of state. */
  readOnly?: boolean;
}

export function GenerationTimeline({
  timeline,
  onContinue,
  onRestart,
  onEdit,
  onApproveScenarios,
  readOnly = false,
}: Props) {
  const isPaused = timeline.status === "paused";
  const isDone = timeline.status === "done";
  const isFailed = timeline.status === "failed";
  const isRunning = timeline.status === "running";
  const isBlocked = timeline.status === "blocked";
  const isScenarios = timeline.status === "scenarios";
  /** The round in flight, or undefined when the run is not in one. */
  const inFlight = inFlightRound(timeline);

  const headerTitle = (() => {
    if (isDone) return "Built";
    if (isFailed) return "Did not work";
    if (isBlocked) return "Stopped at the gate";
    // The run is not working here — it is waiting on the streamer. Saying "drafting" made the
    // one step that needs a person read as though the machine were still going, which is the
    // opposite of what the block underneath is asking for.
    if (isScenarios) return "Check this before we build it";
    if (isPaused) return "Paused for you";
    return "Working on it";
  })();

  const headerSubtitle = timeline.description;

  return (
    <section className="gt">
      <header className="gt-head">
        {/* No spinner beside the title. The row the run is on already carries one, so a
            second one here was the same news twice, half a screen apart. It was also a lie
            while paused: "Paused for you" with a spinner says the machine is still going. */}
        <div className="gt-head-title">
          <strong>{headerTitle}</strong>
        </div>
        <div className="gt-head-desc">{headerSubtitle}</div>
        <div className="gt-head-meta">
          <span>
            {formatDuration(timeline.totalDurationMs)}
            {timeline.rounds.length > 0
              ? ` · Round ${Math.min(
                  timeline.rounds.length + (isRunning ? 1 : 0),
                  3
                )} of 3`
              : null}
          </span>
          {timeline.totalInputTokens + timeline.totalOutputTokens > 0 ? (
            <span className="muted">
              · {(timeline.totalInputTokens + timeline.totalOutputTokens).toLocaleString()}{" "}
              tokens
            </span>
          ) : null}
        </div>
      </header>

      <div className="gt-body">
        {/*
          The preface builds up one row at a time. A row appears when its phase starts, the
          one before it ticks over, and the streamer watches the list fill in rather than
          sitting through a minute of nothing.

          **Two rows, not three.** "Wrote the acceptance tests" is an implementation fact —
          the model writing the test file is how the platform checks itself, and a streamer
          has no action for it. Worse, it was a lie on the review step: that screen is shown
          *before* the tests exist, and a run that is not working renders every row as done,
          so it showed a ✓ over work that had not happened.

          Nothing at all for a revision, which has no triage and no drafting — two greyed
          rows promising work that was never going to happen is worse than no rows.
        */}
        {showPreface(timeline) ? (
          <>
            <ActivityRow
              state={prefaceState("triaging", timeline)}
              label="Checked we can build it"
              {...(timeline.preface.triage
                ? {
                    detail: prefaceDetail(timeline.preface.triage.verdict),
                    durationMs: timeline.preface.triage.durationMs,
                  }
                : {})}
            />
            <ActivityRow
              state={prefaceState("drafting", timeline)}
              label="Worked out what it would do"
              {...(timeline.preface.drafting
                ? {
                    detail: `${timeline.preface.drafting.scenarios} sentences`,
                    durationMs: timeline.preface.drafting.durationMs,
                  }
                : {})}
            />
          </>
        ) : null}

        {/*
          The drafted sentences, rendered where the run actually is in its own process.

          During the review step they are the next thing that happens, so they sit directly
          under the preface that produced them. On a finished run the rounds are the story and
          the sentences are provenance — what this goof was approved to do — so they go after
          the rounds, next to the result. While a run is working they are noise: the streamer
          already reviewed them to get here, and the rounds below are what is happening now.
        */}
        {timeline.draft && isScenarios ? (
          <ScenarioDraft
            rows={timeline.draft.rows}
            problems={timeline.draft.problems}
            readOnly={readOnly || onApproveScenarios === undefined}
            {...(onApproveScenarios ? { onApprove: onApproveScenarios } : {})}
          />
        ) : null}

        {/* Rounds: one section each, with the agent's tool stream inside. Array-index
            keys because rounds within a run never reorder; if the same round index
            appears twice (e.g. drafting and checking for round 1), we append the
            phase so React still sees unique keys. */}
        {timeline.rounds.map((round, i) => (
          <RoundSection key={`${round.index}-${round.phase}-${i}`} round={round} />
        ))}

        {/*
          The round in flight: a row like the ones above it, with the tool steps it has taken
          so far underneath. It is not a `RoundSection` because it has no outcome yet — a card
          with a left border, a dot, a badge and no verdict reads as a different kind of thing
          from the rows above it, and right now it is the same kind of thing: a step the run is
          on, doing something.

          The condition is "the round it is on has no completed entry yet", not "no rounds yet".
          The second was the bug: it left a dead gap for the whole of every round after the
          first, and a streamer watching "Round 2 of 3" above a list that stopped at round 1 has
          no way to tell a working run from a stalled one.
        */}
        {inFlight !== undefined ? (
          <>
            <ActivityRow state="active" label={roundPhaseLabel(timeline.activePhase, inFlight)} />
            {timeline.activeSteps && timeline.activeSteps.length > 0 ? (
              <ol className="gt-steps gt-steps-inflight">
                {timeline.activeSteps.map((step, i) => (
                  <StepRow
                    key={i}
                    step={step}
                    {...(i > 0 ? { prevStep: timeline.activeSteps![i - 1] } : {})}
                  />
                ))}
              </ol>
            ) : null}
          </>
        ) : null}

        {/*
          The same sentences again, for a run that got past the review. Read-only here, and
          deliberately so: approving them a second time is not a thing, and a run that failed
          may have had them marked — the failure surface below is where that is actionable.
        */}
        {timeline.draft && !isScenarios ? (
          <ScenarioDraft rows={timeline.draft.rows} problems={timeline.draft.problems} readOnly />
        ) : null}

        {/* Pause / failure / done affordances. */}
        {isPaused && !readOnly ? (          <PauseCard
            reason={timeline.pauseReason ?? "budget-exhausted"}
            message={
              timeline.pauseMessage ??
              "The model used its budget on the same shape of answer."
            }
            onContinue={onContinue}
            onRestart={onRestart}
            onEdit={onEdit}
          />
        ) : null}

        {isFailed && !readOnly ? (
          <FailureCard
            failure={timeline.failure}
            onEdit={onEdit}
            onRestart={onRestart}
          />
        ) : null}

        {isDone && !readOnly && timeline.result ? (
          <DoneCard result={timeline.result} />
        ) : null}
      </div>
    </section>
  );
}

// -----------------------------------------------------------------------------
// Sub-components.

/**
 * One line of the log: a step the run reached, is on, or has yet to reach.
 *
 * Prefixed `gt-row-pre` because that is the established class and its grid already fits a
 * glyph, a label, a detail and a duration — the in-flight round row uses it too, and two
 * components rendering the same shape under two names is how they drift apart visually.
 */
function ActivityRow({
  state,
  label,
  detail,
  durationMs,
}: {
  state: PrefaceRowState;
  label: string;
  detail?: string;
  durationMs?: number;
}) {
  return (
    <div className={`gt-row gt-row-pre gt-row-${state}`}>
      <span className="gt-glyph">
        {state === "done" ? "✓" : state === "active" ? <Spinner /> : "·"}
      </span>
      <span className="gt-row-label">{label}</span>
      {detail ? <span className="gt-row-detail">— {detail}</span> : null}
      {durationMs !== undefined && durationMs > 0 ? (
        <span className="gt-row-time">{formatDuration(durationMs)}</span>
      ) : null}
    </div>
  );
}

function RoundSection({ round, inFlight = false }: { round: RoundView; inFlight?: boolean }) {
  const tone = inFlight ? "active" : TERMINATION_TONE[round.terminated];
  return (
    <section className={`gt-round gt-round-${tone}`}>
      <header className="gt-round-head">
        <span className={`gt-round-dot gt-round-dot-${tone}`} aria-hidden />
        <span className="gt-round-title">
          {round.title || defaultRoundTitle(round)}
        </span>
        <span className="gt-round-meta">
          <span className="gt-round-time">{formatDuration(round.durationMs)}</span>
          {!inFlight ? (
            <span className={`gt-badge gt-badge-${tone}`}>
              {TERMINATION_LABEL[round.terminated]}
            </span>
          ) : (
            <span className="gt-badge gt-badge-active">in progress</span>
          )}
        </span>
      </header>

      {round.steps.length > 0 ? (
        <ol className="gt-steps">
          {round.steps.map((step, i) => (
            <StepRow key={i} step={step} prevStep={i > 0 ? round.steps[i - 1] : undefined} />
          ))}
        </ol>
      ) : null}

      {round.problems.length > 0 ? (
        <div className="gt-problems">
          <div className="gt-problems-head">
            {round.problems.length === 1 ? "1 problem" : `${round.problems.length} problems`}
          </div>
          <ul>
            {round.problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function StepRow({
  step,
  prevStep,
}: {
  step: ToolStepView;
  /**
   * The step before this one in the same round. Used to mark duplicate submissions —
   * the case where the model calls `submit_answer` four times in a row with the same
   * bundle. The first one renders normally; the rest pick up a faint "same as above"
   * hint so the eye sees the pattern without us having to collapse rows.
   */
  prevStep?: ToolStepView;
}) {
  const [batchOpen, setBatchOpen] = useState(false);
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const isBatch = step.batchItems !== undefined && step.batchItems.length > 0;
  const hasReasoning = !!step.reasoningFull;
  const isDuplicate =
    step.kind === "submit_answer" &&
    prevStep !== undefined &&
    prevStep.kind === "submit_answer" &&
    prevStep.what === step.what;

  return (
    <li
      className={`gt-step ${step.ok ? "" : "gt-step-failed"} ${isDuplicate ? "gt-step-dup" : ""} ${isBatch ? "gt-step-batch" : ""}`}
    >
      <span className="gt-step-glyph" aria-hidden>
        {TOOL_GLYPH[step.kind]}
      </span>
      <span className="gt-step-kind">{TOOL_LABEL[step.kind]}</span>
      <span className="gt-step-what">
        {step.what}
        {isDuplicate ? <span className="gt-step-dup-tag">· same as above</span> : null}
        {step.reasoningPreview && !reasoningOpen ? (
          <span className="gt-step-reasoning-preview">— {step.reasoningPreview}</span>
        ) : null}
      </span>
      {step.durationMs !== undefined && step.durationMs > 0 ? (
        <span className="gt-step-time">{formatDuration(step.durationMs)}</span>
      ) : null}
      {!step.ok && step.error ? (
        <span className="gt-step-error-inline" title={step.error}>
          {shortError(step.error)}
        </span>
      ) : null}
      {isBatch ? (
        <button
          type="button"
          className="gt-step-batch-toggle"
          onClick={() => setBatchOpen((v) => !v)}
          aria-expanded={batchOpen}
        >
          {batchOpen ? "hide names" : "show names"}
        </button>
      ) : null}
      {hasReasoning ? (
        <button
          type="button"
          className="gt-step-reasoning-toggle"
          onClick={() => setReasoningOpen((v) => !v)}
          aria-expanded={reasoningOpen}
        >
          {reasoningOpen ? "hide reasoning" : "show reasoning"}
        </button>
      ) : null}
      {batchOpen && step.batchItems ? (
        <ul className="gt-step-batch-list">
          {step.batchItems.map((item, i) => (
            <li
              key={i}
              className={`gt-step-batch-item ${item.ok ? "" : "gt-step-failed"}`}
            >
              <span className="gt-step-batch-name">{item.what}</span>
              {!item.ok && item.error ? (
                <span className="gt-step-error-inline" title={item.error}>
                  {shortError(item.error)}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {reasoningOpen && hasReasoning ? (
        <div className="gt-step-reasoning">{step.reasoningFull}</div>
      ) : null}
    </li>
  );
}

/**
 * Trim a tool error to its first sentence and ~80 chars. The full message stays on the
 * `title` attribute for hover, so the streamer who wants to read it can. The line of
 * text gets out of the way.
 */
function shortError(err: string): string {
  const trimmed = err.split(/[.\n]/)[0]?.trim() ?? err;
  if (trimmed.length <= 80) return trimmed;
  return trimmed.slice(0, 77) + "…";
}

function PauseCard({
  reason,
  message,
  onContinue,
  onRestart,
  onEdit,
}: {
  reason: NonNullable<GenerationTimelineView["pauseReason"]>;
  message: string;
  onContinue?: () => void;
  onRestart?: () => void;
  onEdit?: () => void;
}) {
  return (
    <aside className="gt-pause">
      <div className="gt-pause-icon" aria-hidden>
        ⏸
      </div>
      <div className="gt-pause-body">
        <strong>Paused — {pauseReasonLabel(reason)}.</strong>
        <p>{message}</p>
        <p className="muted">
          Continuing spends another round on the same shape of answer. Restarting keeps your
          description. Editing lets you change the description before another attempt.
        </p>
        <div className="row">
          {onContinue ? (
            <button type="button" className="primary" onClick={onContinue}>
              Continue for another round
            </button>
          ) : null}
          {onRestart ? (
            <button type="button" onClick={onRestart}>
              Restart
            </button>
          ) : null}
          {onEdit ? (
            <button type="button" className="btn-quiet" onClick={onEdit}>
              Edit description
            </button>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function FailureCard({
  failure,
  onEdit,
  onRestart,
}: {
  failure: GenerationTimelineView["failure"];
  onEdit?: () => void;
  onRestart?: () => void;
}) {
  return (
    <aside className="gt-pause gt-pause-failed">
      <div className="gt-pause-icon" aria-hidden>
        ✗
      </div>
      <div className="gt-pause-body">
        <strong>This one did not work.</strong>
        {failure?.error ? <p>{failure.error}</p> : null}
        {failure?.problems && failure.problems.length > 0 ? (
          <details>
            <summary>What was still wrong</summary>
            <pre>{failure.problems.join("\n")}</pre>
          </details>
        ) : null}
        <div className="row">
          {onEdit ? (
            <button type="button" className="primary" onClick={onEdit}>
              Edit and try again
            </button>
          ) : null}
          {onRestart ? (
            <button type="button" onClick={onRestart}>
              Restart with same description
            </button>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function DoneCard({
  result,
}: {
  result: NonNullable<GenerationTimelineView["result"]>;
}) {
  return (
    <aside className="gt-pause gt-pause-done">
      <div className="gt-pause-icon" aria-hidden>
        ✓
      </div>
      <div className="gt-pause-body">
        <strong>Built — {result.name}.</strong>
        <p>Installed on your overlay.</p>
        <div className="row">
          {result.instanceId ? (
            <a className="primary" href={`/control/${result.instanceId}`}>
              Open in panel
            </a>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function Spinner(): ReactNode {
  return (
    <span className="gt-spinner" aria-hidden>
      <span />
    </span>
  );
}

// -----------------------------------------------------------------------------
// Helpers.

function defaultRoundTitle(round: RoundView): string {
  if (round.phase === "checking") return "Checking";
  if (round.phase === "testing") return "Running tests";
  return round.index === 1 ? "Wrote the bundle" : `Fixed it (round ${round.index})`;
}

function prefaceDetail(verdict: "build" | "cannot_build" | "will_not_build"): string {
  if (verdict === "build") return "buildable";
  if (verdict === "cannot_build") return "missing capability";
  return "policy refusal";
}

function pauseReasonLabel(reason: NonNullable<GenerationTimelineView["pauseReason"]>): string {
  if (reason === "budget-exhausted") return "budget hit";
  if (reason === "stuck") return "stuck on the same shape";
  return "tests failed after repairs";
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s - m * 60);
  return `${m}m ${r.toString().padStart(2, "0")}s`;
}

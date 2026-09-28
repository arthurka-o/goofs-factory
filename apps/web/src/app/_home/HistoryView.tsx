"use client";

import { useState } from "react";
import type { GenerationTimelineView } from "@goofs/types";
import { GenerationTimeline } from "./GenerationTimeline";

/**
 * The "History" section. Claude-web-style session log: every past (and in-flight) generation
 * the streamer has, newest first. A click on a row expands its timeline.
 *
 * For the mock the list is hardcoded (`mockHistoryList`). When the live data is wired up,
 * this becomes a server component that fetches `generation_runs` for the streamer and a
 * client child that polls for tool events while a run is in flight.
 */

interface HistoryRow {
  timeline: GenerationTimelineView;
}

const MOCK_HISTORY: HistoryRow[] = [
  { timeline: mockHistoryListEntry("75041e30-5a2c-45f9-a17a-b2ca99394dc0", "paused") },
  { timeline: mockHistoryListEntry("f37c004e-7594-40a2-9078-63ec34b09300", "done") },
  { timeline: mockHistoryListEntry("c2b1a908-1234-5678-9abc-def012345678", "failed") },
];

function mockHistoryListEntry(jobId: string, kind: "paused" | "done" | "failed") {
  if (kind === "paused") {
    return {
      ...require("./timeline.fixtures").mockPausedTimeline,
      jobId,
      description:
        "I press a button and picture appears on my stream fullscreen for 5 seconds, then fades away",
    } as GenerationTimelineView;
  }
  if (kind === "done") {
    return {
      ...require("./timeline.fixtures").mockDoneTimeline,
      jobId,
    } as GenerationTimelineView;
  }
  return {
    ...require("./timeline.fixtures").mockFailedTimeline,
    jobId,
  } as GenerationTimelineView;
}

export function HistoryView() {
  const [expandedId, setExpandedId] = useState<string | null>(MOCK_HISTORY[0]?.timeline.jobId ?? null);

  return (
    <section className="dash-history">
      <div className="section-head section-head-start">
        <h2>History</h2>
        <span className="muted">
          {MOCK_HISTORY.length} {MOCK_HISTORY.length === 1 ? "run" : "runs"}
        </span>
      </div>

      <p className="muted">
        Every build you've started, with the model's reasoning and tool calls. Paused runs can
        be continued; successful ones are read-only.
      </p>

      <ol className="history-list">
        {MOCK_HISTORY.map(({ timeline }) => {
          const isOpen = expandedId === timeline.jobId;
          return (
            <li key={timeline.jobId} className={`history-row history-${timeline.status}`}>
              <button
                type="button"
                className="history-row-head"
                onClick={() => setExpandedId(isOpen ? null : timeline.jobId)}
                aria-expanded={isOpen}
              >
                <span className={`history-dot history-dot-${timeline.status}`} aria-hidden />
                <span className="history-row-desc">{timeline.description}</span>
                <span className={`history-row-status history-status-${timeline.status}`}>
                  {statusLabel(timeline.status)}
                </span>
                <span className="history-row-time muted">
                  {relativeTime(timeline.totalDurationMs)}
                </span>
                <span className="history-row-caret" aria-hidden>
                  {isOpen ? "▾" : "▸"}
                </span>
              </button>
              {isOpen ? (
                <div className="history-row-body">
                  <GenerationTimeline timeline={timeline} readOnly />
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function statusLabel(status: GenerationTimelineView["status"]): string {
  switch (status) {
    case "running":
      return "running";
    case "paused":
      return "paused";
    case "done":
      return "built";
    case "failed":
      return "failed";
    case "blocked":
      return "blocked";
    case "scenarios":
      return "drafting";
  }
}

function relativeTime(_ms: number): string {
  // The mock durations are all "fresh" — wire to real `started_at` once we have data.
  return "just now";
}

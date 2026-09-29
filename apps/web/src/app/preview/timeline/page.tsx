import {
  mockPausedTimeline,
  mockDoneTimeline,
  mockFailedTimeline,
  mockScenariosTimeline,
  mockTriagingTimeline,
  mockDraftingTimeline,
  mockApprovingTimeline,
  mockFixingTimeline,
} from "@/app/_home/timeline.fixtures";
import { TimelinePreview } from "./TimelinePreview";

/**
 * The mock timeline, on a route that's not behind auth. Same data the History section shows
 * for its empty state and the live MakeGoof path uses while the runtime-side event plumbing
 * is being wired.
 *
 * Use this to review the visual without signing in. The page is deliberately minimal — no
 * dashboard chrome, no nav, just the timeline.
 */
export default function TimelinePreviewPage() {
  return (
    <div className="preview-page">
      <header className="preview-head">
        <h1>Generation timeline — preview</h1>
        <p>
          Four states of the v2 model-activity panel, on mock data. The same component
          renders the review step, the live view while a job runs (<code>/?s=make</code>) and
          the read-only history (<code>/?s=history</code>).
        </p>
      </header>

      <div className="preview-grid">
        <section>
          <h2>Round 2 in progress</h2>
          <p className="muted">
            The gap this fills. The in-flight row used to be gated on{" "}
            <code>rounds.length === 0</code>, so the moment round 1 landed it vanished and
            round 2 had nothing at all until it finished — a header saying "Round 2 of 3"
            above a list that stopped at round 1. The label is the phase the runtime already
            reports, and the rows under it are that round&apos;s real tool calls as they land.
          </p>
          <TimelinePreview timeline={mockFixingTimeline} />
        </section>

        <section>
          <h2>Mid-run — the log building up</h2>
          <p className="muted">
            Four states of a run that has not got to the review step. Each step appears when
            the run <em>reaches</em> it, not when it finishes, so the list fills in rather
            than arriving all at once. "Writing the bundle" is the same row as the two above
            it — it only becomes a card once it has something to put in it. The third one is
            the case a phase name lies about: approving an <em>edited</em> draft re-enters
            triage, and both steps still show as done.
          </p>
          <TimelinePreview timeline={mockTriagingTimeline} />
          <div style={{ height: "0.75rem" }} />
          <TimelinePreview timeline={mockDraftingTimeline} />
          <div style={{ height: "0.75rem" }} />
          <TimelinePreview timeline={mockApprovingTimeline} />
        </section>

        <section>
          <h2>Review — what it would do</h2>
          <p className="muted">
            The step between drafting and building. Five sentences from a two-sentence ask,
            with one parked by triage, one that acts outward, one already rewritten. Click a
            sentence to change it. This is the step the old{" "}
            <code>ScenarioReview</code> card did, inside the timeline instead of replacing it.
          </p>
          <TimelinePreview timeline={mockScenariosTimeline} />
        </section>

        <section>
          <h2>Paused — fullscreen image on trigger</h2>
          <p className="muted">
            Round 2 hit its budget without converging. The model called{" "}
            <code>submit_answer</code> four times with the same bundle. This is the case
            from the real 75041e30-… run on 2026-09-28.
          </p>
          <TimelinePreview timeline={mockPausedTimeline} />
        </section>

        <section>
          <h2>Done — chat pick</h2>
          <p className="muted">A clean run, converged on round 1.</p>
          <TimelinePreview timeline={mockDoneTimeline} />
        </section>

        <section>
          <h2>Failed — slideshow of recent subs</h2>
          <p className="muted">
            Type errors across all 3 rounds. The streamer is shown the failing sentences
            and given the option to reword or restart.
          </p>
          <TimelinePreview timeline={mockFailedTimeline} />
        </section>
      </div>
    </div>
  );
}

"use client";

import { GenerationTimeline } from "@/app/_home/GenerationTimeline";
import type { GenerationTimelineView } from "@goofs/types";

/**
 * Thin wrapper used by the preview route: the buttons are no-ops here, because the timeline
 * is a static render of mock data. The `onContinue` etc. live in the live and history views.
 */
export function TimelinePreview({ timeline }: { timeline: GenerationTimelineView }) {
  return (
    <GenerationTimeline
      timeline={timeline}
      onContinue={() => {
        /* mock — no real action. */
      }}
      onRestart={() => {
        /* mock — no real action. */
      }}
      onEdit={() => {
        /* mock — no real action. */
      }}
      onApproveScenarios={() => {
        /* mock — no real action. */
      }}
    />
  );
}

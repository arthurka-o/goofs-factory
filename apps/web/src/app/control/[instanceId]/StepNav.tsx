"use client";

import type { PanelMode } from "@goofs/types";

export type Step = "ready" | "rehearse" | "live";

const STEPS: { id: Step; label: string }[] = [
  { id: "ready", label: "Ready" },
  { id: "rehearse", label: "Rehearse" },
  { id: "live", label: "Live" },
];

export function parseStep(value: string | undefined): Step | null {
  return value === "ready" || value === "rehearse" || value === "live" ? value : null;
}

/** No URL step means the goof's own state decides: stopped starts at Ready, running opens where it runs. */
export function defaultStep(running: boolean, panelMode: PanelMode): Step {
  if (!running) return "ready";
  return panelMode === "live" ? "live" : "rehearse";
}

export function StepNav({
  step,
  running,
  panelMode,
  onSelect,
}: {
  step: Step;
  running: boolean;
  panelMode: PanelMode;
  onSelect: (step: Step) => void;
}) {
  return (
    <nav className="stepper" aria-label="Control steps">
      <ol>
        {STEPS.map((s, index) => (
          <li key={s.id}>
            <button
              type="button"
              className={s.id === step ? "step on" : "step"}
              aria-current={s.id === step ? "step" : undefined}
              onClick={() => onSelect(s.id)}
            >
              <span className="step-num" aria-hidden>
                {index + 1}
              </span>
              <span className="step-label">{s.label}</span>
              {running &&
              ((s.id === "live" && panelMode === "live") ||
                (s.id === "rehearse" && panelMode !== "live")) ? (
                <span className="step-live" role="img" aria-label="Goof is running">
                  <span className="step-live-dot" />
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

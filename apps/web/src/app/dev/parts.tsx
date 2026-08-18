import type { ReactNode } from "react";
import { LANES, type Lane } from "./content/map";
import { STEP_STATUS_LABEL, type StepStatus } from "./content/traces";

/**
 * Shared pieces for the plumbing pages.
 *
 * Every one of these is a server component: these pages are documentation of a system, and
 * nothing on them needs to react to anything. The one exception is the live wire, which is
 * client-side because watching real frames arrive is the entire point of it.
 */

/** A lane is a trust/process boundary, so it gets a colour and carries it everywhere. */
export function LaneTag({ lane, size }: { lane: Lane; size?: "sm" }) {
  return (
    <span className={size === "sm" ? `dev-lane dev-lane-sm lane-${lane}` : `dev-lane lane-${lane}`}>
      {LANES[lane].label}
    </span>
  );
}

export function StatusTag({ status }: { status: StepStatus }) {
  return (
    <span className={`dev-status dev-status-${status}`}>{STEP_STATUS_LABEL[status]}</span>
  );
}

/** Where to look. Line numbers are omitted on purpose — they rot. */
export function Where({ children }: { children: ReactNode }) {
  return <code className="dev-where">{children}</code>;
}

export function Code({ children }: { children: string }) {
  return <pre className="dev-code">{children}</pre>;
}

export function PageHead({
  eyebrow,
  title,
  lede,
}: {
  eyebrow: string;
  title: string;
  lede: string;
}) {
  return (
    <header className="dev-head">
      <span className="dev-eyebrow">{eyebrow}</span>
      <h1>{title}</h1>
      <p className="dev-lede">{lede}</p>
    </header>
  );
}

"use client";

import { useState, type ReactNode } from "react";
import { ShellChrome, type Account, type SectionId } from "./ShellChrome";
import { FirstRun } from "./FirstRun";

export type { SectionId } from "./ShellChrome";

/**
 * The dashboard: the shared shell (`ShellChrome`) with one section shown at a time on the
 * right. Section bodies are passed in pre-rendered (some are Server Components) and this only
 * decides which one is visible.
 *
 * The section is local state, not a route — the dashboard is one screen a streamer moves
 * around in. `initialSection` only seeds it, so a link from elsewhere (the control panel's
 * back button lands on `?s=goofs`) can open the right pane without this becoming routed.
 */

export function DashboardShell({
  account,
  tokensLeft,
  goofCount,
  devPages,
  sections,
  initialSection = "make",
}: {
  account: Account;
  tokensLeft: number;
  goofCount: number;
  devPages: boolean;
  sections: Record<SectionId, ReactNode>;
  initialSection?: SectionId;
}) {
  const [active, setActive] = useState<SectionId>(initialSection);

  return (
    <>
      <ShellChrome
        account={account}
        tokensLeft={tokensLeft}
        goofCount={goofCount}
        devPages={devPages}
        active={active}
        onSelect={setActive}
      >
        {sections[active]}
      </ShellChrome>
      <FirstRun />
    </>
  );
}

"use client";

import { useCallback, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ShellChrome, type Account, type SectionId } from "./ShellChrome";
import { FirstRun } from "./FirstRun";

export type { SectionId } from "./ShellChrome";

/**
 * The dashboard: the shared shell (`ShellChrome`) with one section shown at a time on the
 * right. Section bodies are passed in pre-rendered (some are Server Components) and this only
 * decides which one is visible.
 *
 * **The active section is mirrored to the URL as `?s=<id>`.** Refresh on a section lands you
 * back on that section — without this, picking "assets" from the sidebar leaves the URL on
 * `?s=library` and a refresh takes you away from the screen you were looking at. The URL
 * update is a `replace`, not a `push`, so navigating between sections does not pile up
 * history entries.
 *
 * `initialSection` only seeds the first render — derived server-side from the search params
 * so the server-rendered HTML and the client URL agree on the first paint.
 */
export function DashboardShell({
  account,
  goofCount,
  devPages,
  sections,
  initialSection = "make",
}: {
  account: Account;
  goofCount: number;
  devPages: boolean;
  sections: Record<SectionId, ReactNode>;
  initialSection?: SectionId;
}) {
  const [active, setActive] = useState<SectionId>(initialSection);
  const router = useRouter();

  const handleSelect = useCallback(
    (id: SectionId) => {
      setActive(id);
      router.replace(`/?s=${id}`, { scroll: false });
    },
    [router]
  );

  return (
    <>
      <ShellChrome
        account={account}
        goofCount={goofCount}
        devPages={devPages}
        active={active}
        onSelect={handleSelect}
      >
        {sections[active]}
      </ShellChrome>
      <FirstRun />
    </>
  );
}
"use client";

import { useCallback, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ShellChrome, type Account, type SectionId } from "./ShellChrome";
import { FirstRun } from "./FirstRun";

export type { SectionId } from "./ShellChrome";

/** `initialSection` only seeds the first render; changing it later does not switch the active section. */
export function DashboardShell({
  account,
  goofCount,
  sections,
  initialSection = "make",
}: {
  account: Account;
  goofCount: number;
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
      <ShellChrome account={account} goofCount={goofCount} active={active} onSelect={handleSelect}>
        {sections[active]}
      </ShellChrome>
      <FirstRun />
    </>
  );
}
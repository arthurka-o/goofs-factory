"use client";

import { useCallback, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ShellChrome, type Account, type SectionId } from "./ShellChrome";
import { FirstRun } from "./FirstRun";

export type { SectionId } from "./ShellChrome";

const SECTIONS: SectionId[] = ["make", "goofs", "usage", "assets", "library", "settings"];

export function DashboardShell({
  account,
  goofCount,
  sections,
}: {
  account: Account;
  goofCount: number;
  sections: Record<SectionId, ReactNode>;
}) {
  const router = useRouter();
  const params = useSearchParams();
  // The URL is the section: a link to `/?s=library` opens the library, and the back button works.
  const requested = params.get("s");
  const active: SectionId = SECTIONS.includes(requested as SectionId)
    ? (requested as SectionId)
    : "make";

  const handleSelect = useCallback(
    (id: SectionId) => {
      router.push(`/?s=${id}`, { scroll: false });
    },
    [router]
  );

  return (
    <>
      <ShellChrome account={account} goofCount={goofCount} active={active} onSelect={handleSelect}>
        {/* The builder stays mounted behind the other sections: a generation that dies when you
            look at another tab cannot be picked up again. */}
        <div hidden={active !== "make"} inert={active !== "make"}>
          {sections.make}
        </div>
        {active === "make" ? null : sections[active]}
      </ShellChrome>
      <FirstRun />
    </>
  );
}

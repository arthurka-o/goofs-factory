"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ShellChrome, type Account, type SectionId } from "@/app/_home/ShellChrome";

/**
 * The control panel wrapped in the dashboard chrome, so a goof opens *inside* the app rather
 * than on a bare page. The nav rail stays put — "Your goofs" is lit — and picking anything on
 * it routes back to the dashboard with that pane seeded.
 */

const HREF: Record<SectionId, string> = {
  make: "/?s=make",
  goofs: "/?s=goofs",
  usage: "/?s=usage",
  assets: "/?s=assets",
  library: "/?s=library",
  settings: "/?s=settings",
};

export function ControlShell({
  account,
  tokensLeft,
  goofCount,
  devPages,
  children,
}: {
  account: Account;
  tokensLeft: number;
  goofCount: number;
  devPages: boolean;
  children: ReactNode;
}) {
  const router = useRouter();

  return (
    <ShellChrome
      account={account}
      tokensLeft={tokensLeft}
      goofCount={goofCount}
      devPages={devPages}
      active="goofs"
      onSelect={(id) => router.push(HREF[id])}
    >
      {children}
    </ShellChrome>
  );
}

"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ShellChrome, type Account, type SectionId } from "@/app/_home/ShellChrome";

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
  goofCount,
  children,
}: {
  account: Account;
  goofCount: number;
  children: ReactNode;
}) {
  const router = useRouter();

  return (
    <ShellChrome
      account={account}
      goofCount={goofCount}
      active="goofs"
      onSelect={(id) => router.push(HREF[id])}
    >
      {children}
    </ShellChrome>
  );
}
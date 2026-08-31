import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { devPagesEnabled } from "@/lib/dev";
import { DevNav, type NavGroup } from "./DevNav";
import { TRACES } from "./content/traces";

/**
 * The plumbing pages.
 *
 * The control panel's guide layer explains the *product* — what a streamer gets and what the
 * platform does for them. This section explains the machine underneath: which process a
 * message is in at each moment, what carries it across a boundary, and which of those hops
 * has genuinely run.
 *
 * Gated rather than merely unlinked. They quote source, name env vars and describe internal
 * seams, none of which belongs in front of a streamer.
 */

export const dynamic = "force-dynamic";

const GROUPS: NavGroup[] = [
  {
    title: "Overview",
    items: [
      { href: "/dev", label: "System map", sub: "parts and wires" },
      { href: "/dev/anatomy", label: "Anatomy", sub: "bundles and tables" },
      { href: "/dev/boundaries", label: "Boundaries", sub: "who owns what" },
      { href: "/dev/requests", label: "Request log", sub: "refusals and drafts" },
    ],
  },
  {
    title: "Traces",
    items: TRACES.map((trace) => ({
      href: `/dev/traces/${trace.id}`,
      label: trace.title,
      sub: `${trace.steps.length} hops`,
    })),
  },
];

export default function DevLayout({ children }: { children: ReactNode }) {
  if (!devPagesEnabled) notFound();

  return (
    <div className="dev">
      <DevNav groups={GROUPS} />
      <main className="dev-main">{children}</main>
    </div>
  );
}

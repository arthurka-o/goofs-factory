import type { ReactNode } from "react";
import Link from "next/link";
import { eq, sql } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
import type { InstanceSnapshot } from "@goofs/types";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { requireInstanceOwnership } from "@/lib/require-session";
import { fetchSnapshot, RuntimeApiError } from "@/lib/runtime";
import { ControlPanel } from "./ControlPanel";
import { ControlShell } from "./ControlShell";
import { RuntimeWaiting } from "./RuntimeWaiting";

export default async function ControlPage({
  params,
  searchParams,
}: {
  params: Promise<{ instanceId: string }>;
  searchParams: Promise<{ step?: string }>;
}) {
  const { instanceId } = await params;
  const { step } = await searchParams;
  const { session, instance } = await requireInstanceOwnership(instanceId);

  const { streamer } = session;
  const account = {
    name: streamer.twitchDisplayName ?? streamer.twitchLogin ?? "signed in",
    login: streamer.twitchLogin,
    avatar: streamer.twitchProfileImageUrl,
  };
  const goofCount =
    db
      .select({ n: sql<number>`count(*)` })
      .from(goofInstances)
      .where(eq(goofInstances.streamerId, session.streamerId))
      .get()?.n ?? 0;

  const shell = (children: ReactNode) => (
    <ControlShell
      account={account}
      goofCount={goofCount}
    >
      <Link href="/?s=goofs" className="control-back">
        <span aria-hidden>←</span> Your goofs
      </Link>
      {children}
    </ControlShell>
  );

  /** The runtime may be mid-restart (`tsx watch` restarts on every edit), so one failed fetch is not fatal: retry before giving up. */
  const result = await fetchSnapshotWithRetry(instanceId);

  if (result.kind === "missing") {
    return shell(
      <section className="control-missing">
        <h1>The runtime does not know this goof</h1>
        <p className="muted">
          It was deleted, or the runtime came back up without it. Your other goofs are still there.
        </p>
        <Link href="/?s=goofs" className="btn-quiet">
          Back to your goofs
        </Link>
      </section>
    );
  }

  if (result.kind === "down") {
    return shell(
      <section className="control-missing">
        <h1>Runtime unreachable</h1>
        <p className="muted">
          The goof runtime is not answering. It usually comes back on its own, and this page keeps
          trying while it does.
        </p>
        <RuntimeWaiting />
      </section>
    );
  }

  return shell(
    <ControlPanel
      snapshot={result.snapshot}
      overlayUrl={`${env.siteUrl}/overlay/${instance.id}/${instance.overlayToken}`}
      wsUrl={env.runtimeWsUrl}
      initialStep={step}
    />
  );
}

/** Four tries over about three seconds — long enough to outlast a restart, short enough that a
 * genuinely absent runtime still says so promptly. */
async function fetchSnapshotWithRetry(
  instanceId: string
): Promise<{ kind: "ok"; snapshot: InstanceSnapshot } | { kind: "missing" } | { kind: "down" }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return { kind: "ok", snapshot: await fetchSnapshot(instanceId) };
    } catch (err) {
      // A 404 is the runtime saying it has no such instance, which retrying will not fix.
      if (err instanceof RuntimeApiError && err.status === 404) return { kind: "missing" };
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }
  return { kind: "down" };
}
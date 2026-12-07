import type { ReactNode } from "react";
import Link from "next/link";
import { eq, sql } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { requireInstanceOwnership } from "@/lib/require-session";
import { fetchSnapshot } from "@/lib/runtime";
import { ControlPanel } from "./ControlPanel";
import { ControlShell } from "./ControlShell";
import { RuntimeWaiting } from "./RuntimeWaiting";

export default async function ControlPage({
  params,
}: {
  params: Promise<{ instanceId: string }>;
}) {
  const { instanceId } = await params;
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
  const snapshot = await fetchSnapshotWithRetry(instanceId);
  if (!snapshot) {
    return shell(
      <section className="control-missing">
        <h1>Runtime unreachable</h1>
        <p className="muted">
          The goof runtime isn&apos;t responding at {env.runtimeUrl}. If it is restarting this
          will clear on its own; otherwise start it with <code>pnpm dev</code>.
        </p>
        <RuntimeWaiting />
      </section>
    );
  }

  return shell(
    <ControlPanel
      snapshot={snapshot}
      overlayUrl={`${env.siteUrl}/overlay/${instance.id}/${instance.overlayToken}`}
      wsUrl={env.runtimeWsUrl}
    />
  );
}

/** Four tries over about three seconds — long enough to outlast a restart, short enough that a
 * genuinely absent runtime still says so promptly. */
async function fetchSnapshotWithRetry(instanceId: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = await fetchSnapshot(instanceId).catch(() => null);
    if (snapshot) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  return null;
}
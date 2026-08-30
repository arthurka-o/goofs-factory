import type { ReactNode } from "react";
import Link from "next/link";
import { eq, sql } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
import { db } from "@/lib/db";
import { devPagesEnabled } from "@/lib/dev";
import { env } from "@/lib/env";
import { requireInstanceOwnership } from "@/lib/require-session";
import { fetchSnapshot } from "@/lib/runtime";
import { mockTokenBalance, streamerUsage } from "@/lib/usage";
import { ControlPanel } from "./ControlPanel";
import { ControlShell } from "./ControlShell";
import { RuntimeWaiting } from "./RuntimeWaiting";

/**
 * The control panel shell. Like the overlay host, it is generic: it fetches whatever the
 * instance currently publishes and renders that. Pointing this route at a different instance
 * changes the whole panel with no redeploy and no code change.
 *
 * It renders inside the same dashboard chrome as the home screen (`ControlShell`) — a goof is
 * a screen within the app, not a page you leave it for.
 */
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
  const tokensLeft = mockTokenBalance(streamerUsage(session.streamerId)).left;
  const goofCount =
    db
      .select({ n: sql<number>`count(*)` })
      .from(goofInstances)
      .where(eq(goofInstances.streamerId, session.streamerId))
      .get()?.n ?? 0;

  const shell = (children: ReactNode) => (
    <ControlShell
      account={account}
      tokensLeft={tokensLeft}
      goofCount={goofCount}
      devPages={devPagesEnabled}
    >
      <Link href="/?s=goofs" className="control-back">
        <span aria-hidden>←</span> Your goofs
      </Link>
      {children}
    </ControlShell>
  );

  /**
   * Retried rather than fetched once, because the common reason this fails is a runtime that
   * is *coming back* rather than one that is absent: `tsx watch` restarts it on every edit to
   * `apps/runtime/src`, and it takes a second or two. Landing here directly from a generation
   * makes that overlap likely rather than rare, and one failed fetch used to turn it into a
   * dead end that stayed dead after the runtime had recovered.
   */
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
      // The guide layer explains this panel; the plumbing pages explain the machine behind
      // it. Dev-only, and gated at the route too — this is a shortcut, not the gate.
      plumbingHref={devPagesEnabled ? `/dev/live/${instance.id}` : null}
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

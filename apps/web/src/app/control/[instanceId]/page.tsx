import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
import { db } from "@/lib/db";
import { devPagesEnabled } from "@/lib/dev";
import { env } from "@/lib/env";
import { fetchSnapshot } from "@/lib/runtime";
import { ControlPanel } from "./ControlPanel";
import { RuntimeWaiting } from "./RuntimeWaiting";

/**
 * The control panel shell. Like the overlay host, it is generic: it fetches whatever the
 * instance currently publishes and renders that. Pointing this route at a different instance
 * changes the whole panel with no redeploy and no code change.
 */
export default async function ControlPage({
  params,
}: {
  params: Promise<{ instanceId: string }>;
}) {
  const { instanceId } = await params;

  const [instance] = db
    .select()
    .from(goofInstances)
    .where(eq(goofInstances.id, instanceId))
    .limit(1)
    .all();
  if (!instance) notFound();

  /**
   * Retried rather than fetched once, because the common reason this fails is a runtime that
   * is *coming back* rather than one that is absent: `tsx watch` restarts it on every edit to
   * `apps/runtime/src`, and it takes a second or two. Landing here directly from a generation
   * makes that overlap likely rather than rare, and one failed fetch used to turn it into a
   * dead end that stayed dead after the runtime had recovered.
   */
  const snapshot = await fetchSnapshotWithRetry(instanceId);
  if (!snapshot) {
    return (
      <main className="panel">
        <h1>Runtime unreachable</h1>
        <p className="muted">
          The goof runtime isn&apos;t responding at {env.runtimeUrl}. If it is restarting this
          will clear on its own; otherwise start it with <code>pnpm dev</code>.
        </p>
        <RuntimeWaiting />
      </main>
    );
  }

  return (
    <main>
      <ControlPanel
        snapshot={snapshot}
        overlayUrl={`${env.siteUrl}/overlay/${instance.id}/${instance.overlayToken}`}
        wsUrl={env.runtimeWsUrl}
        // The guide layer explains this panel; the plumbing pages explain the machine behind
        // it. Dev-only, and gated at the route too — this is a shortcut, not the gate.
        plumbingHref={devPagesEnabled ? `/dev/live/${instance.id}` : null}
      />
    </main>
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

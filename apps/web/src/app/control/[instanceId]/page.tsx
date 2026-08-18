import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
import { db } from "@/lib/db";
import { devPagesEnabled } from "@/lib/dev";
import { env } from "@/lib/env";
import { fetchSnapshot } from "@/lib/runtime";
import { ControlPanel } from "./ControlPanel";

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

  const snapshot = await fetchSnapshot(instanceId).catch(() => null);
  if (!snapshot) {
    return (
      <main className="panel">
        <h1>Runtime unreachable</h1>
        <p className="muted">
          The goof runtime isn&apos;t responding at {env.runtimeUrl}. Start it with{" "}
          <code>pnpm dev</code>.
        </p>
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

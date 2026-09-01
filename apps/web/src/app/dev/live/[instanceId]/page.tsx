import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { fetchSnapshot } from "@/lib/runtime";
import { PageHead, Where } from "../../parts";
import { LiveWire } from "./LiveWire";

/**
 * One instance's wire, live.
 *
 * Deliberately not a second control panel: it renders nothing the goof publishes. The traces
 * describe these hops in prose; this page is where you watch them happen for real, which is
 * the difference between believing the throttle exists and seeing two presses collapse.
 */

export default async function LiveWirePage({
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

  return (
    <>
      <PageHead
        eyebrow="Live wire"
        title={snapshot ? `${snapshot.definition.name} · ${instanceId}` : instanceId}
        lede="Every frame the runtime pushes for this instance, annotated with the call that produced it. The panel and the overlay are subscribers to exactly this stream — so is this page, with the same read-only subscription and no privileges of its own."
      />

      {!snapshot ? (
        <p className="dev-note">
          The runtime isn&apos;t answering at <Where>{env.runtimeUrl}</Where>. The socket below
          will keep retrying; start the runtime with <code>pnpm dev</code>.
        </p>
      ) : (
        <div className="dev-live-facts">
          <span>
            <em>state version</em>
            <code>{snapshot.state.version}</code>
          </span>
          <span>
            <em>running</em>
            <code>{String(snapshot.running)}</code>
          </span>
          <span>
            <em>panel</em>
            <code>{snapshot.panelMode}</code>
          </span>
          <span>
            <em>chat</em>
            <code>{snapshot.chatMode}</code>
          </span>
          <span>
            <em>bundle</em>
            <code>{snapshot.bundleHash.slice(0, 12)}</code>
          </span>
          <span>
            <em>tts</em>
            <code>
              {snapshot.tts.providers.map((p) => p.name).join(", ") || "none"}
              {` · default ${snapshot.tts.defaultProvider}`}
              {snapshot.tts.configured ? "" : " · silent"}
            </code>
          </span>
        </div>
      )}

      <p className="dev-note">
        Drive it from the <Link href={`/control/${instanceId}`}>control panel</Link> in another
        tab and watch what each press produces here.
      </p>

      <LiveWire
        instanceId={instanceId}
        wsUrl={env.runtimeWsUrl}
        initialControlIds={(snapshot?.state.controls ?? []).map((control) => control.id)}
      />
    </>
  );
}

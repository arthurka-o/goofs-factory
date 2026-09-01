import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
// The tokens subpath, not the barrel: this is a server component, and the barrel pulls in
// components that use hooks.
import { themeToCssVars, type ThemeOverrides } from "@goofs/overlay-primitives/tokens";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { fetchSnapshot } from "@/lib/runtime";
import { OverlayClient } from "./OverlayClient";

/**
 * The overlay host.
 *
 * Generic by construction: it knows the instance id and the bundle hash, and mounts whatever
 * view that bundle compiled to. Nothing here is aware of what any goof does — switching
 * which instance this URL points at changes what renders, with no redeploy and no code
 * change, which is the whole point of the milestone.
 *
 * The token gate is hygiene rather than the security boundary (that is the primitive-only
 * API surface and, later, the sandbox) — it stops someone who guesses an instance id from
 * pulling up a streamer's private overlay.
 */
export default async function OverlayPage({
  params,
  searchParams,
}: {
  params: Promise<{ instanceId: string; token: string }>;
  /** `?preview=1` — set only by the control panel's own iframe/pop-out, never by an OBS Browser
   *  Source. It asks `OverlayClient` to say plainly that audio is muted until clicked, instead
   *  of staying quiet until a goof happens to attempt a line. See `OverlayClient`. */
  searchParams: Promise<{ preview?: string }>;
}) {
  const { instanceId, token } = await params;
  const preview = (await searchParams).preview === "1";

  const [instance] = db
    .select()
    .from(goofInstances)
    .where(eq(goofInstances.id, instanceId))
    .limit(1)
    .all();

  // 404 rather than 403 on a bad token: no reason to confirm the instance exists.
  if (!instance || instance.overlayToken !== token) notFound();

  const snapshot = await fetchSnapshot(instanceId).catch(() => null);
  if (!snapshot) notFound();

  /**
   * Theme resolves here, at runtime, into CSS custom properties on the host root — so
   * restyling every goof a streamer owns is a value change on one row, and no generated
   * bundle is rewritten. It reaches the view through the cascade rather than as a prop,
   * which is what lets a theme change restyle without re-rendering anything.
   */
  const themeVars = themeToCssVars(
    (instance.themeOverrides ?? {}) as ThemeOverrides
  );

  return (
    <div style={{ ...themeVars, position: "fixed", inset: 0, overflow: "hidden" } as React.CSSProperties}>
      <OverlayClient
        instanceId={instanceId}
        token={token}
        bundleHash={snapshot.bundleHash}
        hasView={snapshot.hasView}
        initialState={snapshot.state.data}
        initialVersion={snapshot.state.version}
        initialControls={snapshot.instance.controlValues}
        wsUrl={env.runtimeWsUrl}
        preview={preview}
      />
    </div>
  );
}

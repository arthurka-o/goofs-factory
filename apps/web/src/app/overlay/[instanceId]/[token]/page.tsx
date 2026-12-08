import { notFound } from "next/navigation";
// The tokens subpath, not the barrel: this is a server component, and the barrel pulls in
// components that use hooks.
import { themeToCssVars, type ThemeOverrides } from "@goofs/overlay-primitives/tokens";
import { env } from "@/lib/env";
import { fetchSnapshot } from "@/lib/runtime";
import { overlayInstance } from "@/lib/overlay-token";
import { OverlayClient } from "./OverlayClient";
import { OverlayWaiting } from "./OverlayWaiting";

/** The token is not the security boundary; it only stops someone who guesses an instance id from opening a streamer's private overlay. */
export default async function OverlayPage({
  params,
  searchParams,
}: {
  params: Promise<{ instanceId: string; token: string }>;
  /**
   * `?preview=1` is set only by the control panel's iframe/pop-out, never by an OBS Browser Source.
   * In preview mode `OverlayClient` states plainly that audio is muted until clicked.
   */
  searchParams: Promise<{ preview?: string }>;
}) {
  const { instanceId, token } = await params;
  const preview = (await searchParams).preview === "1";

  const instance = overlayInstance(instanceId, token);

  // 404 rather than 403 on a bad token: no reason to confirm the instance exists.
  if (!instance) notFound();

  const snapshot = await fetchSnapshot(instanceId).catch(() => null);
  // The runtime being down is not a missing overlay: the source stays open and waits for it.
  if (!snapshot) return <OverlayWaiting instanceId={instanceId} token={token} />;

  /** Theme reaches the view as CSS custom properties on the host root via the cascade, not as a prop, so restyling needs no re-render. */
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

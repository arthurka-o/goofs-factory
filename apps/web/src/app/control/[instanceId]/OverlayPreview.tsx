"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** OBS's canvas. Every rendering of the preview is a scaled miniature of exactly this. */
const CANVAS_W = 1280;
const CANVAS_H = 720;

/**
 * The real overlay, in an iframe, at the same token-gated route OBS loads — the iframe adds
 * `?preview=1`, which swaps click-anywhere-to-unblock for a mute toggle this panel drives
 * (see `OverlayClient`). The pop-out window gets the bare URL, so it behaves like any tab.
 *
 * Deliberately not a reimplementation of the goof's view. If a preview renders the state
 * itself, it can agree with the panel while disagreeing with the stream — the one failure a
 * preview exists to prevent. Loading the actual route means "it looks right here" and "it looks
 * right in OBS" are the same claim.
 *
 * Two ways to see it bigger, because the controls — not the preview — are what the panel is
 * for:
 *
 * - **Expand**: the preview grows *in place*. The rail column widens and the preview grows with
 *   it, the deck stays right there and operable. This is the one for testing a change: press a
 *   control on the left, watch it land on the right, no window management.
 * - **Window**: the overlay route popped out on its own, to park on a second monitor next to
 *   OBS during an actual show.
 *
 * The iframe is inert (`pointer-events: none`) and starts muted regardless of size — audio is
 * the mute toggle's job, not a stray click's, so it can never double TTS onto the stream by
 * accident. It is always laid out at OBS's canvas size and scaled with a transform, never
 * stretched to the container: the overlay is responsive, so at a narrower width it lays out to
 * *that* width and composes differently from the stream — a preview that then looks fine while
 * disagreeing with OBS is the exact failure it exists to catch.
 */
export function OverlayPreview({
  instanceId,
  overlayToken,
  running,
  wide,
  onToggleWide,
}: {
  instanceId: string;
  overlayToken: string;
  running: boolean;
  /** Controlled by the panel — it drives the desk grid, not just this card. */
  wide: boolean;
  onToggleWide: () => void;
}) {
  const [collapsed, setCollapsed] = useState(false);

  const base = `/overlay/${instanceId}/${overlayToken}`;

  const openWindow = useCallback(() => {
    window.open(base, `goof-preview-${instanceId}`, "width=1280,height=760");
  }, [base, instanceId]);

  return (
    <div className={wide ? "preview preview-wide" : "preview"}>
      <div className="preview-bar">
        <span className="preview-title">Preview</span>
        <span className="preview-sub muted">what your audience sees</span>
        <div className="preview-bar-actions">
          <button className="btn-quiet" onClick={openWindow} disabled={!running}>
            Window
          </button>
          <button className="btn-quiet" onClick={onToggleWide} disabled={!running}>
            {wide ? "Shrink" : "Expand"}
          </button>
          <button
            className="btn-quiet"
            onClick={() => setCollapsed((c) => !c)}
            aria-expanded={!collapsed}
          >
            {collapsed ? "Show" : "Hide"}
          </button>
        </div>
      </div>
      {collapsed ? null : <PreviewStage src={`${base}?preview=1`} running={running} />}
    </div>
  );
}

function PreviewStage({ src, running }: { src: string; running: boolean }) {
  // Bumped to force a remount. OBS reloads its source by hand often enough that having the
  // same escape hatch here is worth one piece of state.
  const [nonce, setNonce] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [scale, setScale] = useState(0);
  // The overlay reports its real audio state back over postMessage, so this can't claim sound
  // is on when the browser refused it.
  const [muted, setMuted] = useState(true);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    // Capped at 1: the preview reduces the stream, never magnifies it. True 1:1 is the
    // pop-out window's job.
    const measure = () => setScale(Math.min(stage.clientWidth / CANVAS_W, 1));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; muted?: boolean } | null;
      if (data?.type === "goofs:preview-audio-state") setMuted(Boolean(data.muted));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const toggleMuted = () => {
    frameRef.current?.contentWindow?.postMessage(
      { type: "goofs:preview-audio", muted: !muted },
      "*"
    );
  };

  return (
    <div className="preview-stage" ref={stageRef}>
      {running ? (
        <button
          type="button"
          className={muted ? "preview-flag preview-mute" : "preview-flag preview-mute is-on"}
          onClick={toggleMuted}
        >
          {muted ? "🔇 Muted" : "🔊 Audio on"}
        </button>
      ) : (
        <span className="preview-flag">transparent in OBS</span>
      )}
      {running ? (
        <button
          className="preview-reload btn-quiet"
          onClick={() => setNonce((n) => n + 1)}
        >
          Reload
        </button>
      ) : null}
      {running ? (
        <iframe
          ref={frameRef}
          key={nonce}
          className="preview-frame preview-frame-inert"
          src={src}
          title="Overlay preview"
          width={CANVAS_W}
          height={CANVAS_H}
          style={{ transform: `scale(${scale})` }}
          // Same-origin and trusted, but it never needs to navigate the panel or open
          // anything, so the capability set stays at what it actually uses.
          sandbox="allow-scripts allow-same-origin"
        />
      ) : (
        <p className="preview-idle">
          Overlay is blank while the goof is stopped.
          <span>
            The runtime compiles a bundle on start, so there is no view to serve yet.
          </span>
        </p>
      )}
    </div>
  );
}

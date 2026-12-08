"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Canvas must stay at OBS's 1920×1080 base resolution; absolute overlay tokens render a third larger at 720p than in OBS. */
const CANVAS_W = 1920;
const CANVAS_H = 1080;

/** Never stretch the iframe to its container: lay it out at 1920×1080 and scale with a transform, or the responsive overlay composes differently than in OBS. */
export function OverlayPreview({
  instanceId,
  overlayToken,
  running,
  wide,
  onToggleWide,
  fixed = false,
  unmuted = false,
  hasView,
}: {
  instanceId: string;
  overlayToken: string;
  running: boolean;
  /** Controlled by the panel — it drives the desk grid, not just this card. */
  wide: boolean;
  onToggleWide?: () => void;
  fixed?: boolean;
  /** Come up with audio on — test mode is "watching my own stream", and that has sound. */
  unmuted?: boolean;
  /** False for a goof with no `view.tsx`: the frame is still mounted for its audio, but it draws nothing. */
  hasView: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const showStage = fixed || !collapsed;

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
          {fixed ? null : (
            <>
              <button
                className="btn-quiet"
                onClick={onToggleWide}
                disabled={!running}
              >
                {wide ? "Shrink" : "Expand"}
              </button>
              <button
                className="btn-quiet"
                onClick={() => setCollapsed((c) => !c)}
                aria-expanded={!collapsed}
              >
                {collapsed ? "Show" : "Hide"}
              </button>
            </>
          )}
        </div>
      </div>
      {showStage ? (
        <PreviewStage
          src={`${base}?preview=1`}
          running={running}
          unmuted={unmuted}
          hasView={hasView}
        />
      ) : null}
    </div>
  );
}

function PreviewStage({
  src,
  running,
  unmuted = false,
  hasView,
}: {
  src: string;
  running: boolean;
  unmuted?: boolean;
  hasView: boolean;
}) {
  // Bumped to force a remount. OBS reloads its source by hand often enough that having the
  // same escape hatch here is worth one piece of state.
  const [nonce, setNonce] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [scale, setScale] = useState(0);
  // The overlay reports its real audio state back over postMessage, so this can't claim sound
  // is on when the browser refused it.
  const [muted, setMuted] = useState(!unmuted);
  // One auto-unmute attempt per frame load: sent on the overlay's first state report, so its
  // message listener is guaranteed up. Reset when the frame remounts.
  const autoUnmuteSent = useRef(false);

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
      if (data?.type !== "goofs:preview-audio-state") return;
      setMuted(Boolean(data.muted));
      // Auto-unmute can be refused without a user gesture; the overlay re-mutes on its next report and one click still fixes it.
      if (unmuted && data.muted && !autoUnmuteSent.current) {
        autoUnmuteSent.current = true;
        frameRef.current?.contentWindow?.postMessage(
          { type: "goofs:preview-audio", muted: false },
          "*"
        );
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [unmuted]);

  const toggleMuted = () => {
    frameRef.current?.contentWindow?.postMessage(
      { type: "goofs:preview-audio", muted: !muted },
      "*"
    );
  };

  return (
    <div className={hasView ? "preview-stage" : "preview-stage preview-stage-audio"} ref={stageRef}>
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
      {running && hasView ? (
        <button
          className="preview-reload btn-quiet"
          onClick={() => {
            autoUnmuteSent.current = false;
            setNonce((n) => n + 1);
          }}
        >
          Reload
        </button>
      ) : null}
      {running && !hasView ? (
        <p className="preview-idle">
          This goof draws no overlay.
          <span>
            It is audio only: sound still plays on your stream, and the mute toggle above lets
            you hear it here.
          </span>
        </p>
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

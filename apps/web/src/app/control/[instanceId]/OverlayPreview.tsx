"use client";

import { useEffect, useRef, useState } from "react";

/** OBS's canvas. The preview is a scaled miniature of exactly this, never a reflow of it. */
const CANVAS_W = 1280;
const CANVAS_H = 720;

/**
 * The real overlay, in an iframe, at the same route OBS loads.
 *
 * Deliberately not a reimplementation of the goof's view. If a preview renders the state
 * itself, it can agree with the panel while disagreeing with the stream — which is the one
 * failure a preview exists to prevent. Loading the actual token-gated route means "it looks
 * right here" and "it looks right in OBS" are the same claim.
 *
 * It stays blank while the goof is stopped, and that is a property of the platform rather than
 * of this component: the runtime compiles a bundle on start, so a stopped instance genuinely
 * has no view chunk to serve.
 *
 * The iframe is sized to OBS's canvas and scaled down with a transform, rather than stretched
 * to whatever width the panel happens to be. Letting it size itself is what a preview must not
 * do: the overlay is responsive, so at a narrower width it lays out to *that* width and
 * composes differently from the stream — the preview then disagrees with OBS while looking
 * perfectly fine, which is the exact failure it exists to catch.
 */
export function OverlayPreview({
  instanceId,
  overlayToken,
  running,
}: {
  instanceId: string;
  overlayToken: string;
  running: boolean;
}) {
  // Bumped to force a remount. OBS reloads its source by hand often enough that having the
  // same escape hatch here is worth one piece of state.
  const [nonce, setNonce] = useState(0);

  const stageRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => setScale(stage.clientWidth / CANVAS_W);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="preview">
      <div className="preview-bar">
        <span className="preview-title">What your audience sees</span>
        <span className="preview-dims">
          {CANVAS_W} × {CANVAS_H}
          {scale > 0 ? ` · ${Math.round(scale * 100)}%` : ""}
        </span>
        <button
          className="btn-quiet"
          onClick={() => setNonce((n) => n + 1)}
          disabled={!running}
        >
          Reload
        </button>
      </div>

      <div className="preview-stage" ref={stageRef}>
        <span className="preview-flag">transparent in OBS</span>
        {running ? (
          <iframe
            key={nonce}
            className="preview-frame"
            src={`/overlay/${instanceId}/${overlayToken}`}
            title="Overlay preview"
            width={CANVAS_W}
            height={CANVAS_H}
            style={{ transform: `scale(${scale})` }}
            // The overlay is same-origin and trusted, but it never needs to navigate the
            // panel or open anything, so the capability set stays at what it actually uses.
            sandbox="allow-scripts allow-same-origin"
          />
        ) : (
          <p className="preview-idle">
            Overlay is blank while the goof is stopped.
            <span>The runtime compiles a bundle on start, so there is no view to serve yet.</span>
          </p>
        )}
      </div>
    </div>
  );
}

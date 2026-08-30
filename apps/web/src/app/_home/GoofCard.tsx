"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

/** OBS's canvas. The thumbnail is a scaled miniature of exactly this. */
const CANVAS_W = 1280;
const CANVAS_H = 720;

interface Props {
  id: string;
  name: string;
  description: string;
  running: boolean;
  version: number;
  overlayUrl: string;
  panelHref: string;
}

export function GoofCard({
  id,
  name,
  description,
  running: initialRunning,
  version,
  overlayUrl,
  panelHref,
}: Props) {
  const router = useRouter();
  const [running, setRunning] = useState(initialRunning);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    setBusy(true);
    setError(null);
    const next = !running;
    setRunning(next); // optimistic
    const res = await fetch(`/api/instances/${id}/platform`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: next ? "start" : "stop" }),
    });
    setBusy(false);
    if (!res.ok) {
      setRunning(!next);
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError(body.error ?? "Could not reach the runtime.");
      return;
    }
    // The thumbnail chunk only exists once the runtime has compiled on start, so give the
    // server component a beat to catch up rather than racing it.
    router.refresh();
  };

  const copy = async () => {
    await navigator.clipboard.writeText(overlayUrl).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <article className="goofcard">
      <Thumbnail running={running} src={overlayUrl} />

      <div className="goofcard-body">
        <div className="goofcard-title">
          <Link href={panelHref}>
            <strong>{name}</strong>
          </Link>
          <span className={running ? "dot on" : "dot"} title={running ? "running" : "stopped"} />
        </div>
        <p className="muted goofcard-desc">{description || "No description."}</p>

        {error ? <p className="error goofcard-error">{error}</p> : null}

        <div className="goofcard-actions">
          <button
            type="button"
            className={running ? "btn-quiet" : "primary"}
            disabled={busy}
            onClick={toggle}
          >
            {busy ? "…" : running ? "Stop" : "Start"}
          </button>
          <Link href={panelHref} className="btn-quiet">
            Open panel
          </Link>
          <button type="button" className="btn-quiet" onClick={copy}>
            {copied ? "Copied" : "Copy OBS URL"}
          </button>
          <span className="goofcard-ver">v{version}</span>
        </div>
      </div>
    </article>
  );
}

/** The real overlay in an iframe — same token-gated route OBS loads — scaled to the card. */
function Thumbnail({ running, src }: { running: boolean; src: string }) {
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
    <div className="goofcard-stage" ref={stageRef}>
      {running && scale > 0 ? (
        <iframe
          className="goofcard-frame"
          src={src}
          title=""
          width={CANVAS_W}
          height={CANVAS_H}
          style={{ transform: `scale(${scale})` }}
          sandbox="allow-scripts allow-same-origin"
          tabIndex={-1}
        />
      ) : (
        <span className="goofcard-idle">{running ? "loading…" : "stopped"}</span>
      )}
    </div>
  );
}

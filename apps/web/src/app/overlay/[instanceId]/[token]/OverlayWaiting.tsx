"use client";

import { useEffect, useState } from "react";

/**
 * The runtime was not answering when the overlay loaded. OBS keeps the source open, so this
 * waits for the runtime and reloads the page the moment it is back.
 */
export function OverlayWaiting({ instanceId, token }: { instanceId: string; token: string }) {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const timer = setInterval(async () => {
      setSeconds((s) => s + 2);
      try {
        const res = await fetch(`/overlay/${instanceId}/${token}/snapshot`, { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as { ok: boolean };
        if (body.ok) window.location.reload();
      } catch {
        /* the runtime is still down */
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [instanceId, token]);

  return (
    <div className="overlay-waiting">
      <p>The runtime is not answering.</p>
      <p className="muted">Retrying… {seconds > 0 ? `${seconds}s` : ""}</p>
    </div>
  );
}

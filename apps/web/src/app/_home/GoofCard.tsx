"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DeleteImpact } from "@goofs/types";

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
      <GoofMenu id={id} name={name} running={running} onDeleted={() => router.refresh()} />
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

/**
 * The card's manage affordance — a quiet corner button, out of the way of the everyday
 * Start / Open / Copy row. Today it holds one item, "Delete goof", which opens a confirm
 * panel over the card.
 *
 * The weight of that confirm scales with what is actually lost: a library goof only loses its
 * live state and re-installs in one click, so a plain confirm is enough; a custom goof is the
 * streamer's only copy — code, every version, the changelog — so deleting it asks them to type
 * the name. The impact is fetched when the panel opens, not per card.
 */
function GoofMenu({
  id,
  name,
  running,
  onDeleted,
}: {
  id: string;
  name: string;
  running: boolean;
  onDeleted: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [impact, setImpact] = useState<DeleteImpact | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openDelete = async () => {
    setMenuOpen(false);
    setDeleting(true);
    setError(null);
    setImpact(null);
    setTyped("");
    try {
      const res = await fetch(`/api/instances/${id}/delete-impact`);
      const body = (await res.json()) as { ok: boolean; impact?: DeleteImpact; error?: string };
      if (!body.ok || !body.impact)
        throw new Error(body.error ?? "Could not check what would be deleted.");
      setImpact(body.impact);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const confirmDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/instances/${id}`, { method: "DELETE" });
      const body = (await res.json()) as { ok: boolean; error?: string };
      if (!body.ok) throw new Error(body.error ?? "Could not delete that goof.");
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const custom = impact?.kind === "custom";
  const nameConfirmed = !custom || typed.trim() === name;

  return (
    <div className="goofcard-menu">
      <button
        type="button"
        className="goofcard-menu-btn"
        aria-label="Manage this goof"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((v) => !v)}
      >
        &#8942;
      </button>

      {menuOpen && (
        <>
          <div className="goofcard-menu-scrim" onClick={() => setMenuOpen(false)} />
          <div className="goofcard-menu-pop" role="menu">
            <button type="button" role="menuitem" className="danger-item" onClick={() => void openDelete()}>
              Delete goof
            </button>
          </div>
        </>
      )}

      {deleting && (
        <div className="goofcard-overlay" role="alertdialog" aria-label={`Delete ${name}`}>
          {error && <p className="error">{error}</p>}
          {!impact && !error && <p className="muted">Checking…</p>}

          {impact && (
            <>
              <p>
                {impact.kind === "library" ? (
                  <>
                    Remove <strong>{name}</strong>? Its saved state — board, pool, counters — is
                    cleared, along with your settings and its OBS URL. You can add it back from the
                    library at any time.
                  </>
                ) : (
                  <>
                    Delete <strong>{name}</strong> for good? This is your only copy.
                    {impact.versionCount > 1
                      ? ` Its code, all ${impact.versionCount} versions, the changelog,`
                      : " Its code, the changelog,"}
                    {impact.forkedFromLibrary ? " your changes to the library goof," : ""} and its
                    saved state are permanently deleted. Regenerating from the same description
                    would not bring back the same goof.
                  </>
                )}
              </p>
              {running && <p className="muted">It&apos;s running now — deleting stops it.</p>}

              {custom && (
                <label className="field">
                  <span>
                    Type <code>{name}</code> to confirm
                  </span>
                  <input
                    type="text"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    autoFocus
                    disabled={busy}
                  />
                </label>
              )}
            </>
          )}

          <div className="goofcard-actions">
            <button
              type="button"
              className="btn-quiet"
              disabled={busy}
              onClick={() => setDeleting(false)}
            >
              Cancel
            </button>
            {impact && (
              <button
                type="button"
                className="danger"
                disabled={busy || !nameConfirmed}
                onClick={() => void confirmDelete()}
              >
                {busy ? "Deleting…" : impact.kind === "library" ? "Remove" : "Delete forever"}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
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

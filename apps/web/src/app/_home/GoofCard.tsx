"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DeleteImpact } from "@goofs/types";
import { ConfirmDialog } from "@/app/_components/ConfirmDialog";

interface Props {
  id: string;
  name: string;
  description: string;
  running: boolean;
  version: number;
  /** The goof's mark; null until one has been drawn. */
  iconSvg: string | null;
  iconAlt: string | null;
  overlayUrl: string;
  panelHref: string;
  /** Section-wide "Customize" state: surfaces the delete control on the card. */
  customizing?: boolean;
}

export function GoofCard({
  id,
  name,
  description,
  running: initialRunning,
  version,
  iconSvg,
  iconAlt,
  overlayUrl,
  panelHref,
  customizing = false,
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
    try {
      const res = await fetch(`/api/instances/${id}/platform`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: next ? "start" : "stop" }),
      });
      if (!res.ok) {
        setRunning(!next);
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? "Could not reach the runtime.");
        return;
      }
      // Running and version come from the server component, so refresh it after the toggle.
      router.refresh();
    } catch {
      setRunning(!next);
      setError("Could not reach the runtime.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(overlayUrl);
      setError(null);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Could not copy. The URL is in the panel, under OBS Browser Source.");
    }
  };

  return (
    <article className={customizing ? "goofcard customizing" : "goofcard"}>
      {customizing && (
        <CardDelete id={id} name={name} running={running} onDeleted={() => router.refresh()} />
      )}
      <Mark name={name} svg={iconSvg} alt={iconAlt} />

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
          <button type="button" className="btn-quiet" onClick={copy}>
            {copied ? "Copied" : "Copy OBS URL"}
          </button>
          <span className="goofcard-ver">v{version}</span>
        </div>
      </div>
    </article>
  );
}

/** Deleting a custom goof is irreversible: it is the only copy of its code, versions, and changelog, so the confirm requires typing the name. */
function CardDelete({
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
  const [open, setOpen] = useState(false);
  const [impact, setImpact] = useState<DeleteImpact | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openDelete = async () => {
    setOpen(true);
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
    <>
      <button
        type="button"
        className="goofcard-del-badge"
        aria-label={`Delete ${name}`}
        onClick={() => void openDelete()}
      >
        &#10005;
      </button>

      <ConfirmDialog
        open={open}
        title={impact?.kind === "library" ? `Remove ${name}?` : `Delete ${name}?`}
        confirmLabel={busy ? "Deleting…" : custom ? "Delete forever" : "Remove"}
        confirmDisabled={busy || !impact || !nameConfirmed}
        onCancel={() => setOpen(false)}
        onConfirm={() => void confirmDelete()}
      >
        {error ? <p className="error" role="alert">{error}</p> : null}
        {!impact && !error ? <p className="muted">Checking…</p> : null}

        {impact ? (
          <>
            <p>
              {impact.kind === "library" ? (
                <>
                  Its saved state — board, pool, counters — is cleared, along with your settings
                  and its OBS URL. You can add it back from the library at any time.
                </>
              ) : (
                <>
                  This is your only copy.
                  {impact.versionCount > 1
                    ? ` Its code, all ${impact.versionCount} versions, the changelog,`
                    : " Its code, the changelog,"}
                  {impact.forkedFromLibrary ? " your changes to the library goof," : ""} and its
                  saved state are permanently deleted. Regenerating from the same description
                  would not bring back the same goof.
                </>
              )}
            </p>
            {running ? <p className="muted">It&apos;s running now — deleting stops it.</p> : null}

            {custom ? (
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
            ) : null}
          </>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

/** The goof's mark, drawn by the icon stage; its initial stands in until the mark exists. */
function Mark({ name, svg, alt }: { name: string; svg: string | null; alt: string | null }) {
  return (
    <div className="goofcard-mark">
      {svg ? (
        // A data URI, not dangerouslySetInnerHTML: the SVG is data, and the card renders no markup.
        <img
          className="goofcard-icon"
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
          alt={alt ?? `${name} icon`}
        />
      ) : (
        <span className="goofcard-initial" aria-hidden="true">
          {name.trim().charAt(0).toUpperCase()}
        </span>
      )}
    </div>
  );
}

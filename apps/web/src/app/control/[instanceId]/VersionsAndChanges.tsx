"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { VersionSummary } from "@goofs/types";
import type { VersionsView } from "@/lib/runtime";
import { ConfirmDialog } from "@/app/_components/ConfirmDialog";
import { Chat } from "./Chat";

export function VersionsAndChanges({
  instanceId,
  onChanged,
  reveal,
}: {
  instanceId: string;
  onChanged: () => void;
  /** The palette asked for the version list rather than the revise chat. */
  reveal?: "versions" | null;
}) {
  const [view, setView] = useState<VersionsView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The version waiting to be confirmed: switching restarts the goof, so it asks first.
  const [pending, setPending] = useState<VersionSummary | null>(null);
  const versionList = useRef<HTMLOListElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/instances/${instanceId}/versions`);
      const body = (await res.json()) as { ok: boolean; error?: string } & Partial<VersionsView>;
      if (body.ok) setView(body as VersionsView);
      else setError(body.error ?? "Could not load version history.");
    } catch {
      setError("Could not reach the server.");
    }
  }, [instanceId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (reveal !== "versions" || !view) return;
    versionList.current?.scrollIntoView({ block: "start" });
  }, [reveal, view]);

  async function switchTo(v: VersionSummary) {
    setError(null);
    setBusy(`v${v.version}`);
    try {
      const res = await fetch(`/api/instances/${instanceId}/version`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version: v.version }),
      });
      const body = (await res.json()) as { ok: boolean; error?: string };
      if (!body.ok) throw new Error(body.error ?? "Could not switch versions.");
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  if (!view) {
    return (
      <section className="card">
        <div className="card-head"><h2>Versions &amp; changes</h2></div>
        <div className="card-body"><p className="muted">{error ?? "Loading…"}</p></div>
      </section>
    );
  }

  const latest = view.versions[0]?.version ?? view.pinnedVersion;
  const behind = view.pinnedVersion < latest;

  return (
    <section className="card">
      <div className="card-head">
        <h2>Versions &amp; changes</h2>
        <span className="muted">
          running v{view.pinnedVersion}
          {behind ? ` · v${latest} available` : ""}
        </span>
      </div>
      <div className="card-body">
        {error ? <p className="form-error">{error}</p> : null}

        <Chat
          instanceId={instanceId}
          canRevise={view.canRevise}
          onChanged={() => {
            void load();
            onChanged();
          }}
        />

        <ol className="version-list" ref={versionList}>
          {view.versions.map((v) => (
            <li key={v.version} className={v.pinned ? "version pinned" : "version"}>
              <div className="version-head">
                <strong>v{v.version}</strong>
                {v.pinned ? <span className="badge">pinned</span> : null}
                {v.parentVersion !== null ? <span className="muted"> from v{v.parentVersion}</span> : null}
                {v.pinned ? null : (
                  <button type="button" className="btn-quiet" disabled={busy !== null} onClick={() => setPending(v)}>
                    {busy === `v${v.version}` ? "Switching…" : "Switch to this"}
                  </button>
                )}
              </div>
              <p className="muted version-built">built {formatDate(v.compiledAt)}</p>
              {v.changelog?.length ? (
                <ul className="version-changelog">
                  {v.changelog.map((line, i) => <li key={i} className="muted">{line}</li>)}
                </ul>
              ) : (
                <p className="muted hint">{v.version === 1 ? "First version." : "No notes."}</p>
              )}
            </li>
          ))}
        </ol>
      </div>

      <ConfirmDialog
        open={pending !== null}
        title={`Switch to version ${pending?.version ?? ""}?`}
        confirmLabel="Switch"
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) void switchTo(pending);
          setPending(null);
        }}
      >
        <p>The goof restarts on the new version, so it drops off stream for a moment.</p>
        {pending && !pending.stateCompatibleWithPinned ? (
          <p>
            This version stores its data differently, so what the goof has collected so far — its
            board, its pool, its counters — is cleared. Settings you typed are kept.
          </p>
        ) : null}
        {pending ? <p className="muted">Built {formatDate(pending.compiledAt)}.</p> : null}
      </ConfirmDialog>
    </section>
  );
}

/** A date the streamer can read at a glance: the day, and the time only when it is not today. */
function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "on an unknown date";
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

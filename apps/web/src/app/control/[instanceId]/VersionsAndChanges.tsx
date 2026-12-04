"use client";

import { useCallback, useEffect, useState } from "react";
import type { VersionSummary } from "@goofs/types";
import type { VersionsView } from "@/lib/runtime";
import { Chat } from "./Chat";

/**
 * The versions of the goof this instance runs, and the chat that adds to them.
 *
 * A turn that changed files is version N+1 and the instance stays where it is: the streamer
 * chooses when to move, with "Switch to this". Every version is kept, with the changelog that
 * explains it.
 */
export function VersionsAndChanges({
  instanceId,
  onChanged,
}: {
  instanceId: string;
  onChanged: () => void;
}) {
  const [view, setView] = useState<VersionsView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  async function switchTo(v: VersionSummary) {
    if (!view) return;
    if (
      !v.stateCompatibleWithPinned &&
      !window.confirm(
        `Version ${v.version} changes the goof's saved data, so switching to it clears the` +
          ` goof's current state (its board, pool, counters). Settings you typed are kept. Continue?`
      )
    ) {
      return;
    }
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
        <div className="card-head">
          <h2>Versions &amp; changes</h2>
        </div>
        <div className="card-body">
          <p className="muted">{error ?? "Loading…"}</p>
        </div>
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

        <ol className="version-list">
          {view.versions.map((v) => (
            <li key={v.version} className={v.pinned ? "version pinned" : "version"}>
              <div className="version-head">
                <strong>v{v.version}</strong>
                {v.pinned ? <span className="badge">running</span> : null}
                {v.parentVersion !== null ? <span className="muted"> from v{v.parentVersion}</span> : null}
                {v.pinned ? null : (
                  <button
                    type="button"
                    className="btn-quiet"
                    disabled={busy !== null}
                    onClick={() => void switchTo(v)}
                  >
                    {busy === `v${v.version}` ? "Switching…" : "Switch to this"}
                  </button>
                )}
              </div>
              {v.changelog && v.changelog.length > 0 ? (
                <ul className="version-changelog">
                  {v.changelog.map((line, i) => (
                    <li key={i} className="muted">
                      {line}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted hint">{v.version === 1 ? "First version." : "No notes."}</p>
              )}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { LibraryGoofSummary } from "@goofs/types";

/**
 * The real goof library — `visibility: "library"` definitions, added to a channel in one
 * click. Today that is the three contract goofs; the catalog fills it later.
 *
 * Adding creates a fresh instance pinned to the latest version and lands the streamer on its
 * control panel. Changing a library goof is a *fork* — offered from the control panel, not
 * here — because a shared definition cannot take an in-place new version.
 *
 * One installation per definition: once a goof is in the streamer's list the card reads
 * "Open" and jumps to the existing instance instead of adding another.
 */
export function LibraryView() {
  const router = useRouter();
  const [goofs, setGoofs] = useState<LibraryGoofSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/library")
      .then((res) => res.json())
      .then((body: { ok: boolean; goofs?: LibraryGoofSummary[]; error?: string }) => {
        if (!live) return;
        if (body.ok && body.goofs) setGoofs(body.goofs);
        else setError(body.error ?? "Could not load the library.");
      })
      .catch(() => live && setError("Could not reach the server."));
    return () => {
      live = false;
    };
  }, []);

  async function add(definitionId: string) {
    setAdding(definitionId);
    setError(null);
    try {
      const res = await fetch(`/api/library/${encodeURIComponent(definitionId)}/install`, {
        method: "POST",
      });
      const body = (await res.json()) as { ok: boolean; instanceId?: string; error?: string };
      if (!body.ok || !body.instanceId) throw new Error(body.error ?? "Could not add that goof.");
      router.push(`/control/${encodeURIComponent(body.instanceId)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setAdding(null);
    }
  }

  return (
    <section className="library">
      <div className="library-head">
        <h2>Goof library</h2>
      </div>
      <p className="muted">Tested, ready-made goofs. Add one, then tweak it in your own words.</p>

      {error && <p className="form-error">{error}</p>}

      {goofs === null ? (
        <p className="muted">Loading…</p>
      ) : goofs.length === 0 ? (
        <p className="muted">Nothing in the library yet.</p>
      ) : (
        <ul className="library-grid">
          {goofs.map((goof) => (
            <li key={goof.definitionId} className="librarycard">
              <strong>{goof.name}</strong>
              <p className="muted">{goof.description}</p>
              <div className="librarycard-foot">
                <span className="needs">
                  {goof.capabilities.length === 0 ? (
                    <span className="need">self-contained</span>
                  ) : (
                    goof.capabilities.map((cap) => (
                      <span key={cap} className="need">
                        {cap}
                      </span>
                    ))
                  )}
                </span>
                {goof.installedInstanceId ? (
                  <button
                    type="button"
                    className="btn-quiet"
                    onClick={() =>
                      router.push(`/control/${encodeURIComponent(goof.installedInstanceId!)}`)
                    }
                  >
                    Open
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-quiet"
                    disabled={adding !== null}
                    onClick={() => add(goof.definitionId)}
                  >
                    {adding === goof.definitionId ? "Adding…" : "Add to my goofs"}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

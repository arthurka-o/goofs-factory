"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { LibraryGoofSummary } from "@goofs/types";

/**
 * Changing a library goof is a fork; a shared definition cannot take an in-place new version.
 * One installation per definition; adding an installed goof opens the existing instance.
 */
export function LibraryView() {
  const router = useRouter();
  const [library, setLibrary] = useState<
    { status: "loading" } | { status: "ready"; goofs: LibraryGoofSummary[] } | { status: "error"; message: string }
  >({ status: "loading" });
  const [adding, setAdding] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLibrary({ status: "loading" });
    try {
      const res = await fetch("/api/library");
      const body = (await res.json()) as { ok: boolean; goofs?: LibraryGoofSummary[]; error?: string };
      if (!res.ok || !body.ok || !body.goofs) throw new Error(body.error ?? "Could not load the library.");
      setLibrary({ status: "ready", goofs: body.goofs });
    } catch (err) {
      setLibrary({
        status: "error",
        message: err instanceof Error ? err.message : "Could not reach the server.",
      });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(definitionId: string) {
    setAdding(definitionId);
    try {
      const res = await fetch(`/api/library/${encodeURIComponent(definitionId)}/install`, {
        method: "POST",
      });
      const body = (await res.json()) as { ok: boolean; instanceId?: string; error?: string };
      if (!body.ok || !body.instanceId) throw new Error(body.error ?? "Could not add that goof.");
      router.push(`/control/${encodeURIComponent(body.instanceId)}`);
    } catch (err) {
      setLibrary({
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      });
      setAdding(null);
    }
  }

  return (
    <section className="library">
      <div className="library-head">
        <h1>Goof library</h1>
      </div>
      <p className="muted">Tested, ready-made goofs. Add one, then tweak it in your own words.</p>

      {library.status === "error" ? (
        <div className="library-error">
          <p className="form-error" role="alert">
            {library.message}
          </p>
          <button type="button" className="btn-quiet" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : null}

      {library.status === "loading" ? (
        <p className="muted" role="status">
          Loading the library…
        </p>
      ) : library.status === "ready" && library.goofs.length === 0 ? (
        <p className="muted">Nothing in the library yet.</p>
      ) : library.status === "ready" ? (
        <ul className="library-grid">
          {library.goofs.map((goof) => (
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
                    onClick={() => void add(goof.definitionId)}
                  >
                    {adding === goof.definitionId ? "Adding…" : "Add to my goofs"}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

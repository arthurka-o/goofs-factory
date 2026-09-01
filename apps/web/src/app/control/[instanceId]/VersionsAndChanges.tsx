"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { GenerationJob, VersionSummary } from "@goofs/types";
import type { VersionsView } from "@/lib/runtime";

/**
 * Step 13 from the control panel: describe a change in plain words and get a new version, then
 * promote it or roll back — with every version kept and a changelog on each.
 *
 * A **private** goof is revised in place (version N+1). A **library** goof is forked first —
 * "Customize" makes the streamer's own copy, and the revision runs on that. The instance is
 * never repinned by a revision; the streamer chooses when to move with "Switch to this".
 */
export function VersionsAndChanges({
  instanceId,
  onChanged,
}: {
  instanceId: string;
  onChanged: () => void;
}) {
  const [view, setView] = useState<VersionsView | null>(null);
  const [feedback, setFeedback] = useState("");
  const [job, setJob] = useState<GenerationJob | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/instances/${instanceId}/versions`);
      const body = (await res.json()) as { ok: boolean } & Partial<VersionsView> & { error?: string };
      if (body.ok) setView(body as VersionsView);
      else setError(body.error ?? "Could not load version history.");
    } catch {
      setError("Could not reach the server.");
    }
  }, [instanceId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll a running revision job, same shape as the create screen's poller.
  useEffect(() => {
    if (!job || job.status !== "running") return;
    const jobId = job.id;
    pollTimer.current = setInterval(async () => {
      const res = await fetch(`/api/goofs/${jobId}`);
      if (res.status === 404) {
        setJob(null);
        setError("Lost track of that change — the server may have restarted.");
        return;
      }
      const body = (await res.json()) as { ok: boolean; job?: GenerationJob };
      if (body.ok && body.job) {
        setJob(body.job);
        if (body.job.status !== "running") void load();
      }
    }, 2000);
    return () => {
      if (pollTimer.current) clearInterval(pollTimer.current);
    };
  }, [job, load]);

  async function suggest() {
    const text = feedback.trim();
    if (!text || !view) return;
    setError(null);
    setBusy("revise");
    try {
      if (!view.canRevise) {
        // Library goof — make the streamer's own copy first.
        const forkRes = await fetch(`/api/instances/${instanceId}/fork`, { method: "POST" });
        const forkBody = (await forkRes.json()) as { ok: boolean; error?: string };
        if (!forkBody.ok) throw new Error(forkBody.error ?? "Could not make your copy.");
        onChanged();
      }
      const res = await fetch(`/api/instances/${instanceId}/revise`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ feedback: text }),
      });
      const body = (await res.json()) as { ok: boolean; job?: GenerationJob; error?: string };
      if (!body.ok || !body.job) throw new Error(body.error ?? "Could not start that change.");
      setJob(body.job);
      setFeedback("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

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
        {error && <p className="form-error">{error}</p>}

        <label className="field">
          <span>Ask for a change</span>
          <textarea
            rows={2}
            value={feedback}
            placeholder="e.g. make the winner's name bigger, and clear it after 10 seconds"
            onChange={(e) => setFeedback(e.target.value)}
            disabled={busy !== null || job?.status === "running"}
          />
        </label>
        {!view.canRevise && (
          <p className="muted hint">
            This is a library goof — asking for a change makes your own copy of it first.
          </p>
        )}
        <button
          type="button"
          className="primary"
          disabled={!feedback.trim() || busy !== null || job?.status === "running"}
          onClick={() => void suggest()}
        >
          {busy === "revise"
            ? "Starting…"
            : job?.status === "running"
              ? "Working on it…"
              : "Make this change"}
        </button>

        {job && job.status === "running" && (
          <p className="muted">
            {job.phase ? `${job.phase}…` : "Working…"}
            {job.round > 1 ? ` (round ${job.round})` : ""}
          </p>
        )}
        {job && job.status === "done" && (
          <p className="form-ok">
            Version {job.revisedVersion} is ready. Switch to it below to put it on stream.
          </p>
        )}
        {job && (job.status === "failed" || job.status === "blocked") && (
          <p className="form-error">
            {job.triage?.reason ??
              job.error ??
              (job.failingScenarios?.length
                ? `It couldn't get this right: ${job.failingScenarios.join("; ")}`
                : "That change didn't work out. Try saying it differently.")}
          </p>
        )}

        <ol className="version-list">
          {view.versions.map((v) => (
            <li key={v.version} className={v.pinned ? "version pinned" : "version"}>
              <div className="version-head">
                <strong>v{v.version}</strong>
                {v.pinned && <span className="badge">running</span>}
                {v.parentVersion !== null && (
                  <span className="muted"> from v{v.parentVersion}</span>
                )}
                {!v.pinned && (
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

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * The on-demand delete — a full removal of one run and its events, distinct from the 90-day
 * redaction that only strips the words. Gated the same way the page is (`devPagesEnabled` on
 * the route); a person clicking this is an operator, not a streamer.
 */
export function DeleteRunButton({ runId }: { runId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (!confirm("Delete this run and every event on it? This cannot be undone.")) return;
    setPending(true);
    setError(null);
    const res = await fetch(`/api/dev/requests/${runId}`, { method: "DELETE" });
    if (res.ok) {
      router.push("/dev/requests");
      return;
    }
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    setError(body.error ?? `Delete failed (${res.status})`);
    setPending(false);
  }

  return (
    <span className="rl-delete">
      <button type="button" className="btn-quiet" onClick={remove} disabled={pending}>
        {pending ? "Deleting…" : "Delete this run"}
      </button>
      {error ? <span className="error">{error}</span> : null}
    </span>
  );
}

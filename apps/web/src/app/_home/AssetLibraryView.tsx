"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { AssetKind, AssetUsage, StoredAsset } from "@/lib/asset-types";
import { formatBytes, pct } from "@/lib/format";
import { ConfirmDialog } from "@/app/_components/ConfirmDialog";

/** After a mutation, call `router.refresh()` so the server component re-reads. */

type Filter = "all" | AssetKind;

const FILTER_LIST: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "image", label: "Images" },
  { id: "audio", label: "Sounds" },
];

export function AssetLibraryView({
  assets,
  usage,
}: {
  assets: StoredAsset[];
  usage: AssetUsage;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [deleting, setDeleting] = useState<StoredAsset | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const shown = assets.filter((a) => filter === "all" || a.kind === filter);
  const used = pct(usage.bytes, usage.quota);

  const uploadFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      setBusy(true);
      setError(null);
      const failures: string[] = [];
      for (const file of list) {
        const form = new FormData();
        form.set("file", file);
        try {
          const res = await fetch("/api/assets", { method: "POST", body: form });
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            failures.push(`${file.name}: ${body.error ?? "upload failed"}`);
          }
        } catch {
          failures.push(`${file.name}: the upload did not reach the server`);
        }
      }
      setBusy(false);
      if (failures.length) setError(failures.join(" · "));
      router.refresh();
    },
    [router]
  );

  const rename = useCallback(
    async (asset: StoredAsset, name: string) => {
      const trimmed = name.trim();
      if (!trimmed || trimmed === asset.name) return;
      const res = await fetch(`/api/assets/${asset.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? "Rename failed");
        return;
      }
      setError(null);
      router.refresh();
    },
    [router]
  );

  const remove = useCallback(
    async (asset: StoredAsset) => {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`/api/assets/${asset.id}`, { method: "DELETE" });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          setError(body.error ?? "Delete failed");
          return;
        }
        router.refresh();
      } catch {
        setError("Could not reach the server.");
      } finally {
        setBusy(false);
      }
    },
    [router]
  );

  return (
    <section className="assetlib">
      <div className="section-head">
        <h1>Assets</h1>
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? "Uploading…" : "Upload files"}
        </button>
      </div>

      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/*,audio/*"
        hidden
        disabled={busy}
        onChange={(e) => {
          if (e.target.files) void uploadFiles(e.target.files);
          e.target.value = "";
        }}
      />

      <div className="assetlib-quota">
        <div className="meter" aria-hidden>
          <span style={{ width: `${used}%` }} />
        </div>
        <p className="muted">
          {formatBytes(usage.bytes)} of {formatBytes(usage.quota)} used · {usage.count} file
          {usage.count === 1 ? "" : "s"}
        </p>
      </div>

      <div
        className={dragging ? "assetlib-drop is-over" : "assetlib-drop"}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length) void uploadFiles(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") inputRef.current?.click();
        }}
      >
        Drop images or sounds here, or click to choose
      </div>

      {error ? <p className="error" role="alert">{error}</p> : null}

      <div className="assetlib-filters">
        {FILTER_LIST.map((f) => (
          <button
            key={f.id}
            type="button"
            className={filter === f.id ? "assetlib-filter on" : "assetlib-filter"}
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <p className="muted dash-empty">
          {assets.length === 0
            ? "No assets yet. Upload an image or a sound to reuse it across your goofs."
            : "Nothing of that kind."}
        </p>
      ) : (
        <ul className="assetlib-grid">
          {shown.map((asset) => (
            <AssetCard
              key={asset.id}
              asset={asset}
              onRename={(name) => rename(asset, name)}
              onDelete={() => setDeleting(asset)}
            />
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={deleting !== null}
        title={`Delete “${deleting?.name ?? ""}”?`}
        confirmLabel="Delete"
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) void remove(deleting);
          setDeleting(null);
        }}
      >
        <p>Any goof still using it loses it, and goes quiet until you upload it again.</p>
      </ConfirmDialog>
    </section>
  );
}

function AssetCard({
  asset,
  onRename,
  onDelete,
}: {
  asset: StoredAsset;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(asset.name);

  return (
    <li className="assetcard">
      <div className={`assetcard-media assetcard-media-${asset.kind}`}>
        {asset.kind === "image" ? (
          // The asset URL is served by our own asset route at runtime, so `next/image` has
          // nothing to optimize: a plain `<img>` is the honest one.
          <img src={asset.url} alt="" loading="lazy" />
        ) : (
          <audio controls preload="none" src={asset.url} aria-label={`Sound: ${asset.name}`} />
        )}
      </div>

      <div className="assetcard-body">
        {editing ? (
          <form
            className="assetcard-rename"
            onSubmit={(e) => {
              e.preventDefault();
              onRename(draft);
              setEditing(false);
            }}
          >
            <input
              autoFocus
              value={draft}
              maxLength={60}
              aria-label="New name"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setDraft(asset.name);
                  setEditing(false);
                }
              }}
            />
            <button type="submit" className="btn-quiet">
              Save
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="assetcard-name"
            title="Rename"
            onClick={() => {
              setDraft(asset.name);
              setEditing(true);
            }}
          >
            {asset.name}
          </button>
        )}

        <div className="assetcard-meta">
          <span className="assetcard-kind">{asset.kind}</span>
          <span className="muted">{formatBytes(asset.bytes)}</span>
          <button type="button" className="assetcard-del" onClick={onDelete}>
            Delete
          </button>
        </div>
      </div>
    </li>
  );
}

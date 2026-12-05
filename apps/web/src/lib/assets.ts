import "server-only";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { assets, type AssetRow } from "@goofs/db";
import { db } from "./db";
import { env } from "./env";
import type { AssetKind, AssetUsage, StoredAsset } from "./asset-types";

export type { AssetKind, AssetUsage, StoredAsset } from "./asset-types";

/**
 * The streamer's media library. One row per uploaded file, owned by a streamer, tagged with a
 * kind an `image` or `audio` control filters against.
 *
 * The file lives under `UPLOADS_DIR` named `<id><ext>` — the same directory `/api/uploads`
 * writes into, so an overlay still needs no CORS for it. What a control stores as its value is
 * the URL `/api/assets/<id><ext>`, not the row id: the runtime and the goof only ever see a
 * URL string, exactly as they did before a library existed.
 */

/** Only what an overlay can render or play, and nothing that could execute. */
const TYPES: Record<string, { kind: AssetKind; ext: string }> = {
  "image/png": { kind: "image", ext: ".png" },
  "image/jpeg": { kind: "image", ext: ".jpg" },
  "image/gif": { kind: "image", ext: ".gif" },
  "image/webp": { kind: "image", ext: ".webp" },
  "audio/mpeg": { kind: "audio", ext: ".mp3" },
  "audio/ogg": { kind: "audio", ext: ".ogg" },
  "audio/wav": { kind: "audio", ext: ".wav" },
  "audio/x-wav": { kind: "audio", ext: ".wav" },
  "audio/webm": { kind: "audio", ext: ".weba" },
};

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".weba": "audio/webm",
};

const MAX_BYTES = 12 * 1024 * 1024;

/**
 * Per-streamer ceiling, env-driven. The closed-beta default is 50 MB. A row with an owner is
 * what lets this be per-account — the old `/api/uploads` had a single 500 MB ceiling across
 * every account, so one signed-in streamer could fill it for everyone.
 */
const MAX_TOTAL_BYTES_PER_STREAMER = env.assetQuotaPerUserBytes;

/** The quota, exported for the library screen's meter. */
export const ASSET_QUOTA_BYTES = MAX_TOTAL_BYTES_PER_STREAMER;

/** TTS cache directory: same path the runtime's `TTS_AUDIO_DIR` resolves to. */
const TTS_DIR = env.ttsAudioDir;

/**
 * Where the uploaded files live. `env.uploadsDir` is already absolute — `env.ts` anchors it to
 * the repo root — so there is nothing left to resolve against the working directory.
 */
const UPLOADS_DIR = env.uploadsDir;

/**
 * Bytes on disk in the TTS audio cache. Files are content-shaped but not content-addressed —
 * the only thing the runtime does with them is hand them out to the overlay — so this walks
 * the directory every check, which is fine: uploads are the rare event, not the hot one.
 *
 * Returns 0 if the directory does not yet exist (fresh clone, no goofs synthesized yet).
 */
async function ttsCacheBytes(): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(TTS_DIR, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fileStat = await stat(join(TTS_DIR, entry.name));
    total += fileStat.size;
  }
  return total;
}

/** Longest a streamer-facing label is allowed to get, on upload or rename. */
const MAX_NAME_LENGTH = 60;

/** Trims a raw label to something a picker can show. Empty (only whitespace) stays empty. */
export function normalizeAssetName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
}

function assetUrl(row: Pick<AssetRow, "id" | "ext">): string {
  return `/api/assets/${row.id}${row.ext}`;
}

export function assetToClient(row: AssetRow): StoredAsset {
  return { id: row.id, kind: row.kind, name: row.name, url: assetUrl(row), bytes: row.bytes };
}

/** What the library screen shows in its quota meter. */
export function assetUsage(streamerId: string): AssetUsage {
  const row = db
    .select({
      bytes: sql<number>`coalesce(sum(${assets.bytes}), 0)`,
      count: sql<number>`count(*)`,
    })
    .from(assets)
    .where(eq(assets.streamerId, streamerId))
    .get();
  return { bytes: row?.bytes ?? 0, quota: ASSET_QUOTA_BYTES, count: row?.count ?? 0 };
}

export function listAssets(streamerId: string, kind?: AssetKind): StoredAsset[] {
  const where = kind
    ? and(eq(assets.streamerId, streamerId), eq(assets.kind, kind))
    : eq(assets.streamerId, streamerId);
  return db
    .select()
    .from(assets)
    .where(where)
    .orderBy(sql`${assets.createdAt} desc`)
    .all()
    .map(assetToClient);
}

export type UploadResult =
  | { ok: true; asset: StoredAsset }
  | { ok: false; status: number; error: string };

export async function storeUpload(streamerId: string, file: File): Promise<UploadResult> {
  const type = TYPES[file.type];
  if (!type) {
    return {
      ok: false,
      status: 415,
      error: `Unsupported file type: ${file.type || "unknown"}`,
    };
  }
  if (file.size > MAX_BYTES) {
    return { ok: false, status: 413, error: "File is over 12MB" };
  }

  // Per-streamer cap first — the message a streamer can act on. Then platform total.
  const used = db
    .select({ total: sql<number>`coalesce(sum(${assets.bytes}), 0)` })
    .from(assets)
    .where(eq(assets.streamerId, streamerId))
    .get();
  if ((used?.total ?? 0) + file.size > MAX_TOTAL_BYTES_PER_STREAMER) {
    return {
      ok: false,
      status: 507,
      error: "Your asset storage is full — remove some files first",
    };
  }

  // Platform total: assets bytes across all streamers + TTS cache on disk. The TTS side is
  // pruned at runtime boot; this is the floor under it. Both together cannot exceed the cap.
  const [totalRow, ttsBytes] = await Promise.all([
    Promise.resolve(
      db
        .select({ total: sql<number>`coalesce(sum(${assets.bytes}), 0)` })
        .from(assets)
        .get()
    ),
    ttsCacheBytes(),
  ]);
  const platformUsed = (totalRow?.total ?? 0) + ttsBytes;
  if (platformUsed + file.size > env.storageTotalBytes) {
    return {
      ok: false,
      status: 507,
      error: "Upload storage is full — try again later",
    };
  }

  const id = randomUUID();
  await mkdir(UPLOADS_DIR, { recursive: true });
  await writeFile(join(UPLOADS_DIR, `${id}${type.ext}`), Buffer.from(await file.arrayBuffer()));

  const name = cleanName(file.name) || defaultName(type.kind);
  db.insert(assets)
    .values({
      id,
      streamerId,
      kind: type.kind,
      name,
      ext: type.ext,
      mimeType: file.type,
      bytes: file.size,
    })
    .run();

  return {
    ok: true,
    asset: { id, kind: type.kind, name, url: `/api/assets/${id}${type.ext}`, bytes: file.size },
  };
}

/**
 * Renames a row the given streamer owns. Returns the updated asset, or null if they do not own
 * it. The name is caller-normalized (`normalizeAssetName`); an empty one is rejected before
 * here. A rename does not reach slots already pointing at the URL — see the schema note.
 */
export function renameAsset(streamerId: string, id: string, name: string): StoredAsset | null {
  const row = db
    .select()
    .from(assets)
    .where(and(eq(assets.id, id), eq(assets.streamerId, streamerId)))
    .get();
  if (!row) return null;

  db.update(assets).set({ name }).where(eq(assets.id, id)).run();
  return assetToClient({ ...row, name });
}

export interface AssetBytes {
  bytes: Buffer;
  contentType: string;
}

/** Serves an asset by the `<id><ext>` path segment. Returns null for anything unresolvable. */
export async function readAssetFile(fileSegment: string): Promise<AssetBytes | null> {
  const match = /^([0-9a-f-]{36})(\.[a-z0-9]+)$/i.exec(fileSegment);
  if (!match) return null;
  const [, id, ext] = match;
  const contentType = CONTENT_TYPE_BY_EXT[ext.toLowerCase()];
  if (!contentType) return null;

  const row = db.select().from(assets).where(eq(assets.id, id)).get();
  if (!row || row.ext.toLowerCase() !== ext.toLowerCase()) return null;

  try {
    const bytes = await readFile(join(UPLOADS_DIR, `${id}${row.ext}`));
    return { bytes, contentType };
  } catch {
    return null;
  }
}

/** Deletes a row the given streamer owns, and its file. No-op (false) if they do not own it. */
export async function deleteAsset(streamerId: string, id: string): Promise<boolean> {
  const row = db
    .select()
    .from(assets)
    .where(and(eq(assets.id, id), eq(assets.streamerId, streamerId)))
    .get();
  if (!row) return false;

  db.delete(assets).where(eq(assets.id, id)).run();
  try {
    await unlink(join(UPLOADS_DIR, `${id}${row.ext}`));
  } catch {
    /* the row is the source of truth; a missing file is not an error worth surfacing */
  }
  return true;
}

/** The uploaded filename, minus extension and path, trimmed to something a picker can show. */
function cleanName(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .trim()
    .slice(0, 60);
}

function defaultName(kind: AssetKind): string {
  return kind === "audio" ? "Sound" : "Image";
}

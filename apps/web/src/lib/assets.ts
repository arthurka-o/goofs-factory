import "server-only";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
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
 * Per-streamer ceiling. The old `/api/uploads` had a single 500MB limit across every account,
 * so one signed-in streamer could fill it for everyone; a row with an owner is what lets this
 * be per-account. Not a billing construct — a floor to stop a single upload loop from filling
 * the disk.
 */
const MAX_TOTAL_BYTES_PER_STREAMER = 250 * 1024 * 1024;

/** The quota, exported for the library screen's meter. */
export const ASSET_QUOTA_BYTES = MAX_TOTAL_BYTES_PER_STREAMER;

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

  const id = randomUUID();
  const dir = resolve(process.cwd(), env.uploadsDir);
  await mkdir(dir, { recursive: true });
  await writeFile(resolve(dir, `${id}${type.ext}`), Buffer.from(await file.arrayBuffer()));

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
    const bytes = await readFile(resolve(process.cwd(), env.uploadsDir, `${id}${row.ext}`));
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
    await unlink(resolve(process.cwd(), env.uploadsDir, `${id}${row.ext}`));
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

export const _internals = { MAX_BYTES, MAX_TOTAL_BYTES_PER_STREAMER, TYPES };

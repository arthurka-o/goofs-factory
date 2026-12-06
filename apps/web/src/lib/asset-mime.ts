import type { AssetKind } from "./asset-types";

/**
 * The mime types the asset library accepts, and the extension each one is stored under.
 *
 * There used to be two copies of each direction — what is accepted, and what a stored file is
 * served as — and they had already drifted. One table in each direction is the fix: a type
 * added here is accepted and served correctly at once, instead of needing a second edit nobody
 * would remember.
 */

export interface AssetMime {
  kind: AssetKind;
  ext: string;
}

/**
 * Every type the library accepts, and what a file of that type is stored as. Only what an
 * overlay can render or play, and nothing that could execute.
 */
export const ASSET_MIME: Record<string, AssetMime> = {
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

/** The type a stored file is served as, by the extension it was stored under. */
export const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".weba": "audio/webm",
};

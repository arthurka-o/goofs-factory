import type { AssetKind } from "./asset-types";

/**
 * The mime types the asset library accepts, and the extension each one is stored under.
 *
 * There were four copies of this table — the library's own map, the library's
 * extension-to-type map, and the legacy `/api/uploads` pair — and they had already drifted:
 * the library took audio, the legacy route did not. The narrowing is deliberate (the legacy
 * route is the write path for overlays deployed before the library existed, and an overlay
 * image control takes a picture, not a sound), so the narrow maps are *derived* from the wide
 * one here instead of copied, and a type added to the library reaches the legacy route on its
 * own rather than needing a second edit nobody would remember.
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

/** The image-only slice of `ASSET_MIME`: what the legacy uploads route accepts. */
export const IMAGE_EXT_BY_TYPE = new Map<string, string>(
  Object.entries(ASSET_MIME)
    .filter(([, mime]) => mime.kind === "image")
    .map(([type, mime]) => [type, mime.ext])
);

/** The image-only slice of `CONTENT_TYPE_BY_EXT`: what the legacy uploads route serves. */
export const IMAGE_TYPE_BY_EXT = new Map<string, string>(
  Object.entries(CONTENT_TYPE_BY_EXT).filter(([, type]) => type.startsWith("image/"))
);

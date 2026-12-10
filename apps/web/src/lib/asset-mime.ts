import type { AssetKind } from "@goofs/types";

export interface AssetMime {
  kind: AssetKind;
  ext: string;
}

export interface AssetType {
  kind: AssetKind;
  /** The mime a file stored under this extension is served as. */
  servedAs: string;
  /** Every mime an upload may declare for this extension. */
  accepts: readonly string[];
}

/**
 * Every type the library accepts, and how a file of that type is stored and served. Only what
 * an overlay can render or play, and nothing that could execute.
 */
export const ASSET_TYPES: Record<string, AssetType> = {
  ".png": { kind: "image", servedAs: "image/png", accepts: ["image/png"] },
  ".jpg": { kind: "image", servedAs: "image/jpeg", accepts: ["image/jpeg"] },
  ".gif": { kind: "image", servedAs: "image/gif", accepts: ["image/gif"] },
  ".webp": { kind: "image", servedAs: "image/webp", accepts: ["image/webp"] },
  ".mp3": { kind: "audio", servedAs: "audio/mpeg", accepts: ["audio/mpeg"] },
  ".ogg": { kind: "audio", servedAs: "audio/ogg", accepts: ["audio/ogg"] },
  // `audio/x-wav` is a deprecated upload alias some browsers still send.
  ".wav": { kind: "audio", servedAs: "audio/wav", accepts: ["audio/wav", "audio/x-wav"] },
  ".weba": { kind: "audio", servedAs: "audio/webm", accepts: ["audio/webm"] },
};

/** The mime an upload declares -> the kind it is and the extension it is stored as. */
export const ASSET_MIME: Record<string, AssetMime> = Object.fromEntries(
  Object.entries(ASSET_TYPES).flatMap(([ext, type]): [string, AssetMime][] =>
    type.accepts.map((mime) => [mime, { kind: type.kind, ext }]),
  ),
);

/** The mime a stored file is served as, by the extension it was stored under. */
export const CONTENT_TYPE_BY_EXT: Record<string, string> = Object.fromEntries(
  Object.entries(ASSET_TYPES).map(([ext, type]) => [ext, type.servedAs]),
);

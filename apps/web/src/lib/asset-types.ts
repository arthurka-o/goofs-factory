/** Client-safe asset types. `@/lib/assets` is `server-only`; the panel needs only these. */

export type AssetKind = "image" | "audio";

export interface StoredAsset {
  id: string;
  kind: AssetKind;
  name: string;
  /** What a control stores as its value, and what an overlay loads. */
  url: string;
}

import type { AssetKind } from "@goofs/types";

export type { AssetKind };

/** Client-safe asset types. `@/lib/assets` is `server-only`; the panel needs only these. */

export interface StoredAsset {
  id: string;
  kind: AssetKind;
  name: string;
  /** What a control stores as its value, and what an overlay loads. */
  url: string;
  /** Bytes on disk. Shown in the library, summed for the quota. */
  bytes: number;
}

/** Per-streamer storage, for the library's quota meter. */
export interface AssetUsage {
  bytes: number;
  quota: number;
  count: number;
}

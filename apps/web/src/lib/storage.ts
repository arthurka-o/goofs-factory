import "server-only";
import { env } from "./env";
import { platformAssetsBytes } from "./usage";
import { ttsCacheBytes } from "./tts-cache";

/**
 * Closed-beta storage breakdown — assets + TTS — compared to the platform total cap. Returned
 * to the admin page as the "where are we spending our bytes" headline.
 *
 * The TTS half is the cache directory's own size, walked by `./tts-cache` — the same walk the
 * upload path does, so the number the admin reads and the number the platform cap is checked
 * against are the same bytes rather than two measurements of the same directory.
 */

export interface PlatformStorage {
  assetsBytes: number;
  ttsBytes: number;
  totalBytes: number;
  capBytes: number;
  pct: number;
}

export async function platformStorage(): Promise<PlatformStorage> {
  const [assetsBytes, ttsBytes] = await Promise.all([Promise.resolve(platformAssetsBytes()), ttsCacheBytes()]);
  const totalBytes = assetsBytes + ttsBytes;
  return {
    assetsBytes,
    ttsBytes,
    totalBytes,
    capBytes: env.storageTotalBytes,
    pct: env.storageTotalBytes > 0 ? Math.min(100, Math.round((totalBytes / env.storageTotalBytes) * 100)) : 0,
  };
}

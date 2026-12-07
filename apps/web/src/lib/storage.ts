import "server-only";
import { env } from "./env";
import { platformAssetsBytes } from "./usage";
import { ttsCacheBytes } from "./tts-cache";

/** ttsBytes comes from walking ./tts-cache, which must be the same directory the upload path writes to. */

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

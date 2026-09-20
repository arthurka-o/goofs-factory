import "server-only";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { env } from "./env";
import { platformAssetsBytes } from "./usage";

/**
 * Closed-beta storage breakdown — assets + TTS — compared to the platform total cap. Returned
 * to the admin page as the "where are we spending our bytes" headline.
 *
 * `env.ttsAudioDir` is anchored to the repo root the same way `apps/runtime/src/env.ts`
 * anchors it on boot, so the two processes see one directory even though their cwds differ.
 */
const TTS_DIR = env.ttsAudioDir;

export interface PlatformStorage {
  assetsBytes: number;
  ttsBytes: number;
  totalBytes: number;
  capBytes: number;
  pct: number;
}

export async function platformStorage(): Promise<PlatformStorage> {
  const [assetsBytes, ttsBytes] = await Promise.all([Promise.resolve(platformAssetsBytes()), ttsDirBytes()]);
  const totalBytes = assetsBytes + ttsBytes;
  return {
    assetsBytes,
    ttsBytes,
    totalBytes,
    capBytes: env.storageTotalBytes,
    pct: env.storageTotalBytes > 0 ? Math.min(100, Math.round((totalBytes / env.storageTotalBytes) * 100)) : 0,
  };
}

async function ttsDirBytes(): Promise<number> {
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
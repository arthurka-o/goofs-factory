import "server-only";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { env } from "./env";

/**
 * Bytes on disk in the TTS audio cache.
 *
 * Files are content-shaped but not content-addressed — the only thing the runtime does with them
 * is hand them out to the overlay — so this walks the directory every check, which is fine:
 * uploads are the rare event, not the hot one.
 *
 * `env.ttsAudioDir` is anchored to the repo root the same way `apps/runtime/src/env.ts` anchors
 * it on boot, so the two processes see one directory even though their cwds differ.
 *
 * Returns 0 if the directory does not yet exist (fresh clone, no goofs synthesized yet).
 */
export async function ttsCacheBytes(): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(env.ttsAudioDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fileStat = await stat(join(env.ttsAudioDir, entry.name));
    total += fileStat.size;
  }
  return total;
}

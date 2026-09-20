import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

/**
 * TTS audio cache is not a replay path — synthesized lines live on disk because the overlay
 * fetches them, and once the line is past, the file has no consumer. With no replay, oldest-
 * first eviction is the right policy: it costs nothing to lose a file the platform will never
 * ask for again, and there is no LRU to maintain.
 *
 * The runtime prunes at boot. We boot rarely (`tsx watch` restarts, deploys, crashes), so a
 * streamer who runs a long stream might push the directory past `capBytes` before the next
 * sweep — the platform-total storage check in `assets.ts` catches the *assets* side, and this
 * one keeps the *cache* side inside its slice of the cap. Both together cannot exceed
 * `BETA_STORAGE_TOTAL_BYTES`.
 */

export interface PruneResult {
  bytesBefore: number;
  bytesAfter: number;
  deletedFiles: number;
}

export async function pruneTtsCache(dir: string, capBytes: number): Promise<PruneResult> {
  if (capBytes <= 0) return { bytesBefore: 0, bytesAfter: 0, deletedFiles: 0 };

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { bytesBefore: 0, bytesAfter: 0, deletedFiles: 0 };
    }
    throw err;
  }

  // Walk once, collect sizes + mtimes, sort oldest-first. We need the mtime to age-evict;
  // a size-only walk cannot tell which file is stale.
  type Entry = { name: string; mtimeMs: number; size: number };
  const files: Entry[] = [];
  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fileStat = await stat(join(dir, entry.name));
    files.push({ name: entry.name, mtimeMs: fileStat.mtimeMs, size: fileStat.size });
    total += fileStat.size;
  }

  const bytesBefore = total;
  if (total <= capBytes) return { bytesBefore, bytesAfter: total, deletedFiles: 0 };

  files.sort((a, b) => a.mtimeMs - b.mtimeMs);

  let deleted = 0;
  for (const file of files) {
    if (total <= capBytes) break;
    try {
      await unlink(join(dir, file.name));
      total -= file.size;
      deleted += 1;
    } catch {
      // A file deleted under us (or never writable) is not worth aborting the sweep for —
      // we make progress on the next boot.
    }
  }

  return { bytesBefore, bytesAfter: total, deletedFiles: deleted };
}
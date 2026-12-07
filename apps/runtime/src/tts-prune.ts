import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

/** Pruning runs only at boot, so the cache directory can exceed `capBytes` between restarts. */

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
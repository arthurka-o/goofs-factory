import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export interface TtsCacheEntry {
  name: string;
  size: number;
  mtimeMs: number;
}

/** Every file in the cache directory with its size and mtime; empty when the directory is not there yet. */
export async function ttsCacheEntries(dir: string): Promise<TtsCacheEntry[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }

  const files: TtsCacheEntry[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fileStat = await stat(join(dir, entry.name));
    files.push({ name: entry.name, size: fileStat.size, mtimeMs: fileStat.mtimeMs });
  }
  return files;
}

import "server-only";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { env } from "./env";

/** env.ttsAudioDir resolves against the repo root, not the process cwd, so runtime and web share one cache directory. */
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

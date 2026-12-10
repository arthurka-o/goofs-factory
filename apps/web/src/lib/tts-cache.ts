import "server-only";
import { ttsCacheEntries } from "@goofs/platform-primitives/src/tts-cache";
import { env } from "./env";

/** env.ttsAudioDir resolves against the repo root, not the process cwd, so runtime and web share one cache directory. */
export async function ttsCacheBytes(): Promise<number> {
  const files = await ttsCacheEntries(env.ttsAudioDir);
  return files.reduce((sum, file) => sum + file.size, 0);
}

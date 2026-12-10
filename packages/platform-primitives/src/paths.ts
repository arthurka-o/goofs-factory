import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Where this package sits in the repo: the default anchor for callers that have no other. */
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/**
 * A relative TTS_AUDIO_DIR 500s in res.sendFile, so it anchors to the repo root.
 * Unset or empty means the repo root's data/tts, the dir the web app measures for the cap.
 */
export function ttsAudioDir(repoRoot: string = PACKAGE_ROOT): string {
  return resolve(repoRoot, process.env.TTS_AUDIO_DIR || "data/tts");
}

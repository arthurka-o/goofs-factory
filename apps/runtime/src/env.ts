import { config as loadDotenv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readEnv } from "@goofs/config";
import { ttsAudioDir } from "@goofs/platform-primitives/src/paths";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

loadDotenv({ path: resolve(REPO_ROOT, ".env"), quiet: true });

export const env = { ...readEnv({ repoRoot: REPO_ROOT }), ttsAudioDir: ttsAudioDir(REPO_ROOT) };

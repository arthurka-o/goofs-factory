import { resolve } from "node:path";
import { readEnv } from "@goofs/config";
import { ttsAudioDir } from "@goofs/platform-primitives/src/paths";

/** Next runs from `apps/web`, so the repo root is two levels up; the `.env` shared with `apps/runtime` and `docker compose` lives there. */
const REPO_ROOT = resolve(process.cwd(), "..", "..");

// The root `.env` is loaded by `next.config.ts`, not here: Turbopack won't resolve `dotenv` into the Server Components graph, so it cannot be loaded in this module.

export const env = { ...readEnv({ repoRoot: REPO_ROOT }), ttsAudioDir: ttsAudioDir(REPO_ROOT) };

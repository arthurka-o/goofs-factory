import { config as loadDotenv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ttsAudioDir } from "@goofs/platform-primitives/src/tts";

const RUNTIME_PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(RUNTIME_PKG_DIR, "..", "..");

loadDotenv({ path: resolve(REPO_ROOT, ".env"), quiet: true });

/** Relative `DATABASE_PATH` values resolve against the repo root, not the package directory; runtime and web then open different database files. */
function fromRepoRoot(path: string): string {
  return resolve(REPO_ROOT, path);
}

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

export const env = {
  databasePath: fromRepoRoot(required("DATABASE_PATH", "data/goofs.db")),
  internalApiToken: required("INTERNAL_API_TOKEN", "dev-internal-token"),
  httpPort: Number(process.env.RUNTIME_HTTP_PORT ?? 4001),
  publicUrl: required("RUNTIME_PUBLIC_URL", "http://localhost:4001"),

  streamerId: required("STREAMER_ID", "dev-streamer"),
  streamerTwitchLogin: required("TWITCH_LOGIN", "dev_streamer"),

  twitchClientId: process.env.TWITCH_CLIENT_ID ?? "",
  twitchClientSecret: process.env.TWITCH_CLIENT_SECRET ?? "",

  // After `generationRetentionDays`, a finished run is redacted in place: verdict, outcome and token counts stay, the free text is deleted. 0 disables it.
  generationRetentionDays: Number(process.env.GENERATION_RETENTION_DAYS ?? 0),

  /** Hand-written contract goofs, seeded as ordinary definitions at boot. */
  goofsDir: process.env.GOOFS_DIR ?? resolve(REPO_ROOT, "goofs"),
  /** The glyph index and its cache. A product asset, so overriding GOOFS_DIR does not move it. */
  iconDir: process.env.ICON_DIR ?? resolve(REPO_ROOT, "goofs", "icons"),
  /** The app's stylesheet. The icon palette is read from it, so a brand colour is written once. */
  brandCssPath: process.env.BRAND_CSS_PATH ?? resolve(REPO_ROOT, "apps/web/src/app/globals.css"),
  /** Compiled bundles. Content-addressed and disposable — everything re-derives from source. */
  goofCacheDir: process.env.GOOF_CACHE_DIR ?? resolve(RUNTIME_PKG_DIR, ".goof-cache"),

  // Keep these beta limits in sync with `apps/web/src/lib/env.ts`; the two copies are not shared, so drift makes the runtime's pre-flight checks disagree.
  tokensPerUserPerDay: Number(process.env.BETA_TOKENS_PER_USER_PER_DAY ?? 500_000),
  /** Platform-wide daily LLM token ceiling. */
  tokensTotalPerDay: Number(process.env.BETA_TOKENS_TOTAL_PER_DAY ?? 20_000_000),
  /** `TTS_AUDIO_DIR` is capped at this size; the oldest files are deleted at boot until it fits. TTS audio is cache-only, so oldest-first loss is fine. */
  ttsCacheBytes: Number(process.env.BETA_TTS_CACHE_BYTES ?? 5 * 1024 * 1024 * 1024),

  /** Derive `TTS_AUDIO_DIR` only in `@goofs/platform-primitives`; computing it here too makes the writer and the web app measure different directories, so the cap goes unenforced. */
  ttsAudioDir: ttsAudioDir(),
};

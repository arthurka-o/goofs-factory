import "dotenv/config";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUNTIME_PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(RUNTIME_PKG_DIR, "..", "..");

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

export const env = {
  databasePath: required("DATABASE_PATH", "../../data/goofs.db"),
  internalApiToken: required("INTERNAL_API_TOKEN", "dev-internal-token"),
  httpPort: Number(process.env.RUNTIME_HTTP_PORT ?? 4001),
  publicUrl: required("RUNTIME_PUBLIC_URL", "http://localhost:4001"),

  // MVP is single-streamer and self-dogfooded (MVP.md), so there is no signup/session layer
  // yet — one seeded streamer, identified by config. The schema carries multi-streamer
  // shapes regardless, which is why this is worth stating rather than inferring.
  streamerId: required("STREAMER_ID", "dev-streamer"),
  streamerTwitchLogin: required("TWITCH_LOGIN", "dev_streamer"),

  twitchClientId: process.env.TWITCH_CLIENT_ID ?? "",
  twitchClientSecret: process.env.TWITCH_CLIENT_SECRET ?? "",

  // TTS provider selection and its credentials live entirely in @goofs/tts — no vendor name
  // belongs in the platform's own env surface.

  /** Hand-written contract goofs, seeded as ordinary definitions at boot. */
  goofsDir: process.env.GOOFS_DIR ?? resolve(REPO_ROOT, "goofs"),
  /** Compiled bundles. Content-addressed and disposable — everything re-derives from source. */
  goofCacheDir: process.env.GOOF_CACHE_DIR ?? resolve(RUNTIME_PKG_DIR, ".goof-cache"),
};

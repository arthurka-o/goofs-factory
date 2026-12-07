import { resolve } from "node:path";

/** Next runs from `apps/web`, so the repo root is two levels up; the `.env` shared with `apps/runtime` and `docker compose` lives there. */
const REPO_ROOT = resolve(process.cwd(), "..", "..");

// The root `.env` is loaded by `next.config.ts`, not here: Turbopack won't resolve `dotenv` into the Server Components graph, so it cannot be loaded in this module.

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`Missing required env var: ${name}`);
  return value;
}

/** Anchor relative paths to the repo root: the runtime and this app run from different directories, so a cwd-relative `DATABASE_PATH` opens two separate databases. */
function fromRepoRoot(path: string): string {
  return resolve(REPO_ROOT, path);
}

/** The storage cap measures the directory the runtime writes into, so this must match `@goofs/platform-primitives` exactly; a second rule counts the wrong bytes. */
export function ttsAudioDir(): string {
  return fromRepoRoot(process.env.TTS_AUDIO_DIR || "data/tts");
}

export const env = {
  databasePath: fromRepoRoot(required("DATABASE_PATH", "data/goofs.db")),
  internalApiToken: required("INTERNAL_API_TOKEN", "dev-internal-token"),
  runtimeUrl: required("RUNTIME_PUBLIC_URL", "http://localhost:4001"),
  /** Handed to the browser: the overlay and the panel both subscribe per goof instance. */
  runtimeWsUrl: required("NEXT_PUBLIC_RUNTIME_WS_URL", "ws://localhost:4001"),
  streamerId: required("STREAMER_ID", "dev-streamer"),

  twitchClientId: process.env.TWITCH_CLIENT_ID ?? "",
  twitchClientSecret: process.env.TWITCH_CLIENT_SECRET ?? "",
  /** Must match the seeded streamer's Twitch login: the first matching sign-in claims the pre-seeded `STREAMER_ID` row instead of creating a new streamer. */
  twitchLogin: process.env.TWITCH_LOGIN ?? "",
  siteUrl: required("SITE_URL", "http://localhost:3000"),

  /** Backs the `image` control kind. Same-origin, so overlays need no CORS for pictures. */
  uploadsDir: fromRepoRoot(process.env.UPLOADS_DIR ?? "data/uploads"),
  /** Both processes start from different cwds, so this must resolve to the same directory the runtime writes into, or the storage check and TTS prune diverge. */
  ttsAudioDir: ttsAudioDir(),

  // The runtime enforces its own copies of these caps in its env module; changing them here does not change what the runtime enforces.
  assetQuotaPerUserBytes: Number(process.env.BETA_ASSET_QUOTA_PER_USER_BYTES ?? 50 * 1024 * 1024),
  /** The cap counts total `assets.bytes` across all streamers plus the on-disk size of `data/tts/`; the runtime prunes that cache at boot to stay in budget. */
  storageTotalBytes: Number(process.env.BETA_STORAGE_TOTAL_BYTES ?? 20 * 1024 * 1024 * 1024),
  /** Daily LLM tokens one streamer may spend, summed across pre-install + runtime calls. */
  tokensPerUserPerDay: Number(process.env.BETA_TOKENS_PER_USER_PER_DAY ?? 500_000),
  /** Platform-wide daily LLM token ceiling across every streamer. */
  tokensTotalPerDay: Number(process.env.BETA_TOKENS_TOTAL_PER_DAY ?? 20_000_000),
  /** Admin access requires a case-insensitive match against the signed-in session's `twitchLogin`; an empty value disables `/admin/*` routes. */
  adminTwitchLogin: process.env.ADMIN_TWITCH_LOGIN ?? "",
};

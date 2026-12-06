import { resolve } from "node:path";

/**
 * Next runs from its own app directory, which is what the relative fallbacks below have always
 * assumed. The repo root is two levels up from there, and it is where the `.env` shared with
 * `apps/runtime` and `docker compose` lives.
 */
const REPO_ROOT = resolve(process.cwd(), "..", "..");

// The root `.env` is loaded by `next.config.ts`, not here. Next only auto-loads `.env` from the
// app directory and there is no `apps/web/.env`, so until that landed this app ran entirely on
// the fallbacks below, silently — the same defect the runtime had. It has to happen in the
// config because this module is reached from Server Components, and Turbopack will not resolve
// `dotenv` into that graph; `next.config.ts` is plain Node and runs before any of it.

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`Missing required env var: ${name}`);
  return value;
}

/**
 * Anchors a configured relative path to the repo root rather than to `process.cwd()`.
 *
 * The root `.env` says `DATABASE_PATH=./data/goofs.db`, which is only meaningful from the repo
 * root — and the two processes run from different directories. Resolved against the working
 * directory instead, the runtime opens `apps/runtime/data/goofs.db` while this app opens
 * `data/goofs.db`, and the halves of one system stop sharing a database: the runtime seeds
 * instances this app cannot see, so every overlay and panel route 404s on an instance that
 * demonstrably exists.
 */
function fromRepoRoot(path: string): string {
  return resolve(REPO_ROOT, path);
}

/**
 * The TTS audio directory — the same directory the runtime writes into.
 *
 * `@goofs/platform-primitives` owns that derivation and the runtime reads it from there, but
 * this app cannot import that package: it is not one of `apps/web`'s dependencies, and adding
 * one is not this cleanup's business. So this is the web app's copy of the same rule — a
 * relative `TTS_AUDIO_DIR` is anchored to the repo root, an absolute one is used as it is, and
 * an unset one means the repo root's `data/tts`.
 *
 * The two must not drift. This app caps the platform's storage by measuring the directory the
 * runtime writes into; a second rule would leave the cap counting bytes that are not there
 * while the real audio grows unchecked.
 */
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
  /**
   * The dogfood streamer's Twitch login. On the first sign-in whose Twitch login matches this,
   * the pre-seeded `STREAMER_ID` row is claimed rather than a fresh streamer created — so the
   * seeded contract goofs, `twitch-probe` and live chat keep working for whoever runs the box.
   */
  twitchLogin: process.env.TWITCH_LOGIN ?? "",
  siteUrl: required("SITE_URL", "http://localhost:3000"),

  /** Backs the `image` control kind. Same-origin, so overlays need no CORS for pictures. */
  uploadsDir: fromRepoRoot(process.env.UPLOADS_DIR ?? "data/uploads"),
  /**
   * The directory the runtime synthesises into. Resolved against the repo root, the same rule
   * `@goofs/platform-primitives` applies — so the platform-total storage check (web side) and
   * the TTS cache prune (runtime side) see the same directory, even though each process
   * starts from its own cwd.
   */
  ttsAudioDir: ttsAudioDir(),

  // --- Closed-beta limits. Env-driven so they can be tuned per deployment without a rebuild.
  // All have safe defaults; the closed-beta caps are in the runtime's env module. The two
  // processes read the
  // same env file, but only this app opens `uploadsDir` for writes — the runtime uses its own
  // `ttsPrune` for the TTS cache.
  //
  /** Per-streamer upload ceiling. Total `assets.bytes` for one streamer cannot exceed this. */
  assetQuotaPerUserBytes: Number(process.env.BETA_ASSET_QUOTA_PER_USER_BYTES ?? 50 * 1024 * 1024),
  /**
   * Combined platform ceiling for user content: total `assets.bytes` across every streamer
   * plus the on-disk size of `data/tts/`. The runtime prunes the TTS cache at boot to keep it
   * in budget; this app refuses new uploads when both together would exceed the cap.
   */
  storageTotalBytes: Number(process.env.BETA_STORAGE_TOTAL_BYTES ?? 20 * 1024 * 1024 * 1024),
  /** Daily LLM tokens one streamer may spend, summed across pre-install + runtime calls. */
  tokensPerUserPerDay: Number(process.env.BETA_TOKENS_PER_USER_PER_DAY ?? 500_000),
  /** Platform-wide daily LLM token ceiling across every streamer. */
  tokensTotalPerDay: Number(process.env.BETA_TOKENS_TOTAL_PER_DAY ?? 20_000_000),
  /**
   * Twitch login that may view `/admin/*`. Closed-beta has one admin — Arthur. Compared
   * case-insensitively against the signed-in session's `twitchLogin`. Empty disables admin
   * routes even if env is present locally.
   */
  adminTwitchLogin: process.env.ADMIN_TWITCH_LOGIN ?? "",
};

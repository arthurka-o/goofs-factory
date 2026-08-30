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
};

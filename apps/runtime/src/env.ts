import { config as loadDotenv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUNTIME_PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(RUNTIME_PKG_DIR, "..", "..");

// The `.env` lives at the repo root and is shared with `apps/web` and `docker compose`, but
// dotenv reads `process.cwd()` and turbo runs each task from its own package directory — so
// the bare `dotenv/config` import this replaced silently found nothing under `pnpm dev`, and
// every local run quietly used the fallbacks below. That is why real credentials appeared not
// to work: `TTS_PROVIDER=azure` in the root file never reached this process, and TTS resolved
// to silence. Anchor the path to the repo instead of the working directory.
loadDotenv({ path: resolve(REPO_ROOT, ".env"), quiet: true });

/**
 * Anchors a configured relative path to the repo root rather than to `process.cwd()`.
 *
 * The root `.env` says `DATABASE_PATH=./data/goofs.db`, which is only meaningful from the repo
 * root — and both processes run from their own package directory. Without this, the runtime
 * opens `apps/runtime/data/goofs.db` while the web app opens `data/goofs.db`, and the two
 * halves of one system quietly stop sharing a database: the runtime seeds instances the web
 * app cannot see, so every overlay and panel route 404s on an instance that demonstrably
 * exists. `docker compose` never hit this because each container's WORKDIR is its own app.
 */
function fromRepoRoot(path: string): string {
  return resolve(REPO_ROOT, path);
}

/**
 * Normalized in place, rather than exported, because two independent readers derive it: this
 * process's `/tts/:file` route and `@goofs/platform-primitives`, which owns audio storage and
 * reads the variable itself. Rewriting it once here is what keeps them agreeing — the root
 * `.env` sets `./data/tts`, and a relative path reaches `res.sendFile` as a 500 ("path must be
 * absolute") rather than as a wrong-but-working directory, so the failure lands on the streamer
 * as audio that never arrives.
 */
if (process.env.TTS_AUDIO_DIR) {
  process.env.TTS_AUDIO_DIR = fromRepoRoot(process.env.TTS_AUDIO_DIR);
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

  // The runtime's own streamer id, used at boot for the contract-goof seed and as the default
  // `streamerId` for `GenerationJobs` when called from a CLI script (generate-web, revise-web).
  // The HTTP server passes the signed-in streamer per request, so this is a fallback for the
  // operator-facing scripts rather than the live multi-streamer path; see `apps/web`'s
  // `resolveStreamerForTwitch` for how the seeded row is claimed by the first matching sign-in.
  streamerId: required("STREAMER_ID", "dev-streamer"),
  streamerTwitchLogin: required("TWITCH_LOGIN", "dev_streamer"),

  twitchClientId: process.env.TWITCH_CLIENT_ID ?? "",
  twitchClientSecret: process.env.TWITCH_CLIENT_SECRET ?? "",

  // TTS provider selection and its credentials live entirely in @goofs/tts — no vendor name
  // belongs in the platform's own env surface.

  /**
   * How long the generation event log keeps the streamer's *words* — the description and the
   * drafted/approved sentences. After this many days a finished run is redacted in place: the
   * verdict, outcome and token counts stay (refusal rate is a question about all of history),
   * the free text goes. See `pruneGenerationHistory`.
   *
   * **Off by default (`0`).** Pre-launch there are no real streamers and no real text, and
   * `rm data/goofs.db` is the reset. This becomes a real number when there is something to
   * protect; the machinery is wired so that is the only change needed.
   */
  generationRetentionDays: Number(process.env.GENERATION_RETENTION_DAYS ?? 0),

  /** Hand-written contract goofs, seeded as ordinary definitions at boot. */
  goofsDir: process.env.GOOFS_DIR ?? resolve(REPO_ROOT, "goofs"),
  /** Compiled bundles. Content-addressed and disposable — everything re-derives from source. */
  goofCacheDir: process.env.GOOF_CACHE_DIR ?? resolve(RUNTIME_PKG_DIR, ".goof-cache"),

  // --- Closed-beta limits. Mirrored from apps/web/src/lib/env.ts so the runtime's
  // pre-flight checks agree with the web app's storage totals without a shared package.
  /** Daily LLM tokens one streamer may spend; same default as the web env. */
  tokensPerUserPerDay: Number(process.env.BETA_TOKENS_PER_USER_PER_DAY ?? 500_000),
  /** Platform-wide daily LLM token ceiling. */
  tokensTotalPerDay: Number(process.env.BETA_TOKENS_TOTAL_PER_DAY ?? 20_000_000),
  /**
   * On-disk ceiling for `TTS_AUDIO_DIR`. Oldest files are deleted at boot until the directory
   * fits. Default 5 GB; combined with the assets cap this fits the 40 GB Hetzner box with
   * headroom for code, runtime, DB, and the compiled-bundle cache. TTS audio is cache only —
   * no replay path exists yet, so oldest-first loss is fine.
   */
  ttsCacheBytes: Number(process.env.BETA_TTS_CACHE_BYTES ?? 5 * 1024 * 1024 * 1024),
};

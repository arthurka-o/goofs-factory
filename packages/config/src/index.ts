import { resolve } from "node:path";

export interface ReadEnvOptions {
  /** The directory that relative paths anchor to. */
  repoRoot: string;
}

export interface EnvFact<T extends string | number> {
  /** The environment variable the fact is read from. */
  name: string;
  /** The value used when the variable is unset. */
  default: T;
  /** True when a deployment must set the variable; the default is a development convenience. */
  required: boolean;
  /** Turns the variable's raw value into the fact's value. */
  read: (raw: string | undefined, options: ReadEnvOptions) => T;
}

const stringFact = (name: string, value: string, required: boolean): EnvFact<string> => ({
  name,
  default: value,
  required,
  read: (raw) => raw ?? value,
});

const numberFact = (name: string, value: number, required: boolean): EnvFact<number> => ({
  name,
  default: value,
  required,
  read: (raw) => Number(raw ?? value),
});

/**
 * A relative path anchors to the repo root: the runtime and the web app run from different
 * directories, so a cwd-relative path opens two different files.
 */
const pathFact = (name: string, value: string, required: boolean): EnvFact<string> => ({
  name,
  default: value,
  required,
  read: (raw, { repoRoot }) => resolve(repoRoot, raw ?? value),
});

const FACTS = {
  databasePath: pathFact("DATABASE_PATH", "data/goofs.db", true),
  internalApiToken: stringFact("INTERNAL_API_TOKEN", "dev-internal-token", true),
  runtimeUrl: stringFact("RUNTIME_PUBLIC_URL", "http://localhost:4001", true),
  /** Handed to the browser: the overlay and the panel both subscribe per goof instance. */
  runtimeWsUrl: stringFact("NEXT_PUBLIC_RUNTIME_WS_URL", "ws://localhost:4001", true),
  siteUrl: stringFact("SITE_URL", "http://localhost:3000", true),
  httpPort: numberFact("RUNTIME_HTTP_PORT", 4001, false),
  streamerId: stringFact("STREAMER_ID", "dev-streamer", true),
  /** Must match the seeded streamer's Twitch login: the first matching sign-in claims the pre-seeded `STREAMER_ID` row instead of creating a new streamer. */
  twitchLogin: stringFact("TWITCH_LOGIN", "", false),
  twitchClientId: stringFact("TWITCH_CLIENT_ID", "", false),
  twitchClientSecret: stringFact("TWITCH_CLIENT_SECRET", "", false),
  /** Admin access requires a case-insensitive match against the signed-in session's `twitchLogin`; an empty value disables `/admin/*` routes. */
  adminTwitchLogin: stringFact("ADMIN_TWITCH_LOGIN", "", false),
  /** After `generationRetentionDays`, a finished run is redacted in place: verdict, outcome and token counts stay, the free text is deleted. 0 disables it. */
  generationRetentionDays: numberFact("GENERATION_RETENTION_DAYS", 0, false),
  /** Hand-written contract goofs, seeded as ordinary definitions at boot. */
  goofsDir: pathFact("GOOFS_DIR", "goofs", false),
  /** The glyph index and its cache. A product asset, so overriding GOOFS_DIR does not move it. */
  iconDir: pathFact("ICON_DIR", "goofs/icons", false),
  /** The app's stylesheet. The icon palette is read from it, so a brand colour is written once. */
  brandCssPath: pathFact("BRAND_CSS_PATH", "apps/web/src/app/globals.css", false),
  /** Compiled bundles. Content-addressed and disposable — everything re-derives from source. */
  goofCacheDir: pathFact("GOOF_CACHE_DIR", "apps/runtime/.goof-cache", false),
  /** Backs the `image` control kind. Same-origin, so overlays need no CORS for pictures. */
  uploadsDir: pathFact("UPLOADS_DIR", "data/uploads", false),
  /** Daily LLM tokens one streamer may spend, summed across pre-install + runtime calls. */
  tokensPerUserPerDay: numberFact("BETA_TOKENS_PER_USER_PER_DAY", 500_000, false),
  /** Platform-wide daily LLM token ceiling across every streamer. */
  tokensTotalPerDay: numberFact("BETA_TOKENS_TOTAL_PER_DAY", 20_000_000, false),
  /** `TTS_AUDIO_DIR` is capped at this size; the oldest files are deleted at boot until it fits. TTS audio is cache-only, so oldest-first loss is fine. */
  ttsCacheBytes: numberFact("BETA_TTS_CACHE_BYTES", 5 * 1024 * 1024 * 1024, false),
  assetQuotaPerUserBytes: numberFact("BETA_ASSET_QUOTA_PER_USER_BYTES", 50 * 1024 * 1024, false),
  /** The cap counts total `assets.bytes` across all streamers plus the on-disk size of `data/tts/`; the runtime prunes that cache at boot to stay in budget. */
  storageTotalBytes: numberFact("BETA_STORAGE_TOTAL_BYTES", 20 * 1024 * 1024 * 1024, false),
};

type FactValue<F> = F extends { default: infer T } ? T : never;

export type Env = {
  [K in keyof typeof FACTS]: FactValue<(typeof FACTS)[K]>;
};

/** Reads every fact from `process.env`, so it must run after the app has loaded its `.env`. */
export function readEnv(options: ReadEnvOptions): Env {
  const values: Record<string, string | number> = {};
  for (const [key, fact] of Object.entries(FACTS)) {
    values[key] = fact.read(process.env[fact.name], options);
  }
  // The compiler cannot see that a fact's read returns that fact's own type.
  return values as Env;
}

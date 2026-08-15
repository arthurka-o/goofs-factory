function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`Missing required env var: ${name}`);
  return value;
}

export const env = {
  databasePath: required("DATABASE_PATH", "../../data/goofs.db"),
  internalApiToken: required("INTERNAL_API_TOKEN", "dev-internal-token"),
  runtimeUrl: required("RUNTIME_PUBLIC_URL", "http://localhost:4001"),
  streamerId: required("STREAMER_ID", "dev-streamer"),

  twitchClientId: process.env.TWITCH_CLIENT_ID ?? "",
  twitchClientSecret: process.env.TWITCH_CLIENT_SECRET ?? "",
  siteUrl: required("SITE_URL", "http://localhost:3000"),
};

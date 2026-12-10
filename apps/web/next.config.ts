import { config as loadDotenv } from "dotenv";
import { resolve } from "node:path";
import type { NextConfig } from "next";

// Repo-root `.env` must be loaded here: Turbopack won't resolve `dotenv` into the `src/lib/env.ts` graph imported by Server Components.
loadDotenv({ path: resolve(process.cwd(), "..", "..", ".env"), quiet: true });

const nextConfig: NextConfig = {
  output: "standalone",
  /**
   * Next keeps a dev-server lock in `distDir`, so a harness sharing `.next` cannot start
   * while `pnpm dev` runs. Keep `distDir` relative: an absolute path creates `apps/web/tmp/...`.
   */
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // Workspace packages ship TS source (no prebuild step) — Next needs to transpile them itself.
  transpilePackages: [
    "@goofs/types",
    "@goofs/config",
    "@goofs/db",
    "@goofs/goof-sdk",
    "@goofs/overlay-primitives",
    "@goofs/platform-primitives",
    "@goofs/twitch",
  ],
  agentRules: false,
};

export default nextConfig;

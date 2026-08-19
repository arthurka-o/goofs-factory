import { config as loadDotenv } from "dotenv";
import { resolve } from "node:path";
import type { NextConfig } from "next";

// The `.env` shared with `apps/runtime` and `docker compose` lives at the repo root, and Next
// only auto-loads one from the app directory. Loading it here rather than in `src/lib/env.ts`
// is deliberate: that module is imported by Server Components, and Turbopack will not resolve
// `dotenv` into that graph. This file is evaluated by plain Node before the app starts.
loadDotenv({ path: resolve(process.cwd(), "..", "..", ".env"), quiet: true });

const nextConfig: NextConfig = {
  output: "standalone",
  /**
   * Overridable so the browser harness can run its own Next server while a `pnpm dev` is up.
   * Not a nicety: Next keeps a dev-server lock inside this directory and refuses to start a
   * second one against it — *"Another next dev server is already running"* — so a harness
   * sharing `.next` cannot run at all on a working machine.
   *
   * Must stay a relative path. Next resolves it inside the app directory rather than as an
   * absolute one, so pointing it at a temp dir silently creates `apps/web/tmp/...` instead.
   */
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // Workspace packages ship TS source (no prebuild step) — Next needs to transpile them itself.
  transpilePackages: [
    "@goofs/types",
    "@goofs/db",
    "@goofs/goof-sdk",
    "@goofs/overlay-primitives",
    "@goofs/platform-primitives",
  ],
  agentRules: false,
};

export default nextConfig;

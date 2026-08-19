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

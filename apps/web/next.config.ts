import type { NextConfig } from "next";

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

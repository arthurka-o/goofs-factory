# Runtime container. Runs via tsx (not a tsc build) deliberately — apps/runtime imports
# workspace packages (@goofs/platform-primitives, @goofs/db, ...) that ship TS source with no build
# step of their own; tsx's loader hook transpiles those on import same as it does in dev, so
# there's one code path instead of two. Simplest thing that works at single-streamer scale
# (Implementation Plan's stated bias) — revisit if/when this needs a leaner image.
#
# Copies the whole monorepo rather than cherry-picking package.json files: pnpm's lockfile
# covers every workspace package, so a partial copy breaks `--frozen-lockfile`. Costs build
# cache efficiency, not correctness — the right tradeoff at this scale.
FROM node:22-slim AS base
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile

EXPOSE 4001
WORKDIR /repo/apps/runtime
CMD ["pnpm", "exec", "tsx", "src/index.ts"]

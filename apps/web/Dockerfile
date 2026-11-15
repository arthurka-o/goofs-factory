# Copies the whole monorepo rather than cherry-picking package.json files: pnpm's lockfile
# covers every workspace package, so a partial copy breaks `--frozen-lockfile`. Costs build
# cache efficiency, not correctness — the right tradeoff at this scale.
FROM node:22.23.4-slim AS base
RUN corepack enable
WORKDIR /repo

FROM base AS builder
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @goofs/web build

FROM base AS runner
ENV NODE_ENV=production
COPY --from=builder /repo/apps/web/.next/standalone ./
COPY --from=builder /repo/apps/web/.next/static ./apps/web/.next/static
WORKDIR /repo/apps/web
EXPOSE 3000
CMD ["node", "server.js"]

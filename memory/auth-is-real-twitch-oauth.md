As of 2026-08-30 the web app is no longer "one seeded streamer from env". It has real auth:

- **Twitch OAuth is sign-in** (`apps/web/src/lib/auth.ts`, `src/lib/twitch.ts`, `src/app/api/auth/twitch/{start,callback}/route.ts`, `src/app/api/auth/logout/route.ts`). One grant carries the chat scopes (`user:read:chat`, `user:write:chat`) — no separate "connect chat" step. The old `/api/twitch/{connect,callback}` routes are deleted.
- **DB-backed sessions**: `sessions` table (migration 0008), opaque token in an httpOnly `gf_session` cookie. Logout/expiry = DELETE.
- **`require-session.ts` is split from `auth.ts`** on purpose: `next/navigation` (`redirect`/`notFound`) can't load under the route-handler tests' `--conditions=react-server`. Route handlers use `sessionFromRequest` / `instanceGuardFromRequest` from `auth.ts`; pages use `requireSession` / `requireInstanceOwnership` from `require-session.ts`.
- **Per-tenant**: `/`, `/create`, `/control/*` require a session; instance routes + `/api/goofs` check ownership; runtime `GenerationJobs.start(desc, { streamerId, ... })` takes the streamer per request (`env.streamerId` is now only a fallback for CLI/seed/`connectLive`).
- **`resolveStreamerForTwitch`**: (1) known `twitchUserId` → reuse row; (2) unclaimed `STREAMER_ID` row + login matches `TWITCH_LOGIN` → claim it (keeps seeded goofs + `twitch-probe` working for the dogfood user); (3) else fresh `streamer_<uuid>`.

**Still open** (see [iteration-is-the-main-path](iteration-is-the-main-path.md) and STATUS): `connectLive` + `twitch-probe` still resolve `env.streamerId` not the instance's streamer; `/dev/*` still on the `ENABLE_DEV_PAGES` flag (no admin role); OAuth start route has no rate-limit / `force_verify`; uploads store is shared (session-gated but no per-streamer quota).

Twitch dev app must have `${SITE_URL}/api/auth/twitch/callback` as an OAuth Redirect URL (changed from `/api/twitch/callback`).

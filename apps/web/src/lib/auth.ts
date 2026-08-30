import "server-only";
import { cache } from "react";
import { randomBytes, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { and, eq, isNull, lt } from "drizzle-orm";
import { encryptToken, goofInstances, sessions, streamers, type StreamerRow } from "@goofs/db";
import { db } from "./db";
import { env } from "./env";
import type { TwitchTokens, TwitchUser } from "./twitch";

/**
 * Sessions, the whole of the auth layer.
 *
 * Twitch OAuth is the only way in (see `api/auth/twitch/*`), so there is no password state and
 * nothing to verify here — a session is just "this browser is acting as this streamer, until
 * `expiresAt`". The id is an opaque random token; the row is the source of truth, so logout and
 * expiry are a `DELETE`, not a signature that keeps validating after we stopped trusting it.
 */

const COOKIE = "gf_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface Session {
  streamerId: string;
  streamer: StreamerRow;
}

/**
 * Reads and validates the session cookie. Per-request memoized: a page and its API siblings all
 * call this and there is no reason to hit SQLite more than once a render.
 *
 * A lapsed row is deleted on read rather than swept on a timer — the next visit after expiry is
 * exactly when we have the id in hand and a write is cheap.
 */
export const getSession = cache(async (): Promise<Session | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;

  const row = db
    .select({ session: sessions, streamer: streamers })
    .from(sessions)
    .innerJoin(streamers, eq(sessions.streamerId, streamers.id))
    .where(eq(sessions.id, token))
    .get();

  if (!row) return null;

  if (Date.parse(row.session.expiresAt) < Date.now()) {
    db.delete(sessions).where(eq(sessions.id, token)).run();
    return null;
  }

  return { streamerId: row.streamer.id, streamer: row.streamer };
});

/**
 * Turns a completed Twitch OAuth into the streamer this browser signs in as, and stores the
 * refreshed chat tokens on that row.
 *
 * Three cases, in order:
 *  1. We already know this Twitch user → update their tokens and profile.
 *  2. Nobody has this Twitch user yet, but the pre-seeded `STREAMER_ID` row is still unclaimed
 *     and this login is the configured dogfood login → claim that row. This is what keeps the
 *     seeded contract goofs, `twitch-probe` and live chat working for whoever runs the box,
 *     with no extra setup.
 *  3. Otherwise → a brand-new streamer.
 */
export function resolveStreamerForTwitch(user: TwitchUser, tokens: TwitchTokens): string {
  const profile = {
    twitchUserId: user.id,
    twitchLogin: user.login,
    twitchDisplayName: user.displayName,
    twitchProfileImageUrl: user.profileImageUrl,
    twitchAccessTokenEnc: encryptToken(tokens.accessToken),
    twitchRefreshTokenEnc: encryptToken(tokens.refreshToken),
  };

  const existing = db
    .select()
    .from(streamers)
    .where(eq(streamers.twitchUserId, user.id))
    .get();
  if (existing) {
    db.update(streamers).set(profile).where(eq(streamers.id, existing.id)).run();
    return existing.id;
  }

  if (env.twitchLogin && user.login.toLowerCase() === env.twitchLogin.toLowerCase()) {
    const claimed = db
      .update(streamers)
      .set(profile)
      .where(and(eq(streamers.id, env.streamerId), isNull(streamers.twitchUserId)))
      .run();
    if (claimed.changes > 0) return env.streamerId;
  }

  const id = `streamer_${randomUUID()}`;
  db.insert(streamers).values({ id, ...profile }).run();
  return id;
}

export async function createSession(
  streamerId: string,
  userAgent?: string | null
): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  db.insert(sessions)
    .values({
      id: token,
      streamerId,
      userAgent: userAgent ?? null,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    })
    .run();

  // Housekeeping while we hold the connection: drop this streamer's already-dead rows.
  db.delete(sessions)
    .where(and(eq(sessions.streamerId, streamerId), lt(sessions.expiresAt, new Date().toISOString())))
    .run();

  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) db.delete(sessions).where(eq(sessions.id, token)).run();
  jar.delete(COOKIE);
}

/**
 * Route-handler variant: same lookup, but reads the token off a `Request` rather than the
 * ambient `cookies()` store. Returns null instead of redirecting — a JSON route answers 401,
 * it does not bounce the browser.
 */
export function sessionFromRequest(req: Request): Session | null {
  const token = readCookie(req.headers.get("cookie"), COOKIE);
  if (!token) return null;

  const row = db
    .select({ session: sessions, streamer: streamers })
    .from(sessions)
    .innerJoin(streamers, eq(sessions.streamerId, streamers.id))
    .where(eq(sessions.id, token))
    .get();
  if (!row) return null;
  if (Date.parse(row.session.expiresAt) < Date.now()) {
    db.delete(sessions).where(eq(sessions.id, token)).run();
    return null;
  }
  return { streamerId: row.streamer.id, streamer: row.streamer };
}

/**
 * Route-handler gate for the per-instance endpoints. Returns the session when this browser owns
 * the instance, or a ready-to-return `NextResponse`-shaped `{ status, error }` when it does not.
 */
export function instanceGuardFromRequest(
  req: Request,
  instanceId: string
): { session: Session } | { status: number; error: string } {
  const session = sessionFromRequest(req);
  if (!session) return { status: 401, error: "Sign in first." };

  const instance = db
    .select({ streamerId: goofInstances.streamerId })
    .from(goofInstances)
    .where(eq(goofInstances.id, instanceId))
    .get();
  if (!instance || instance.streamerId !== session.streamerId) {
    return { status: 404, error: "No such goof" };
  }
  return { session };
}

function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

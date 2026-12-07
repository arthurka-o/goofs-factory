import { eq } from "drizzle-orm";
import { streamers } from "@goofs/db";
import { TwitchAuthSession, type TwitchSession } from "@goofs/twitch/real";
import { TWITCH_SCOPES } from "@goofs/twitch/scopes";
// Imported for its side effect as much as for its values: it is what anchors `.env` to the repo
// root, so a probe run from anywhere reads the same file the runtime reads.
import { env } from "../../src/env";
import { db } from "../../src/db";
import { fail } from "./cli";

/** The streamer row both probes read: whose channel they are about to touch. */
export type StreamerRow = typeof streamers.$inferSelect;

/** What Twitch says the token carries, and what of the roadmap it does not. */
export interface Grant {
  /** The login the token belongs to. */
  login: string;
  /** Every scope the token carries. */
  scopes: string[];
  /** The roadmap scopes this grant does not carry — a drift between two copies of the list. */
  missing: string[];
}

/** Re-running connect without disconnecting the app re-grants the same scopes: Twitch only grants scopes asked for at authorize time. */
export const CONNECT_FLOW_HINT =
  "Re-run the connect flow — Twitch only grants scopes that were asked for at authorize time, " +
  "and the consent screen only re-shows once the app is disconnected " +
  "(https://www.twitch.tv/settings/connections)";

export async function preflight(): Promise<StreamerRow> {
  if (!env.twitchClientId || !env.twitchClientSecret) {
    fail(
      "TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET are not set",
      "Register an app at https://dev.twitch.tv/console/apps and put both in the root .env"
    );
  }

  const [row] = await db
    .select()
    .from(streamers)
    .where(eq(streamers.id, env.streamerId))
    .limit(1);

  if (!row) fail(`No streamer row for STREAMER_ID=${env.streamerId}`, "Start the runtime once to seed it");
  if (!row.twitchAccessTokenEnc || !row.twitchUserId) {
    fail(
      `Streamer ${env.streamerId} has no stored Twitch tokens`,
      `Open ${process.env.SITE_URL ?? "http://localhost:3000"} and sign in with Twitch` +
        ` (as ${env.streamerTwitchLogin || "the dogfood login"}, so this row is the one claimed)`
    );
  }

  console.log(`streamer=${env.streamerId} twitchLogin=${row.twitchLogin} twitchUserId=${row.twitchUserId}`);
  return row;
}

/** The session a probe talks to Twitch through. */
export interface ProbeSession {
  /** The auth session: the chat source takes this one, not the resolved session. */
  auth: TwitchAuthSession;
  /** The resolved session: the Helix client and the broadcaster's id. */
  session: TwitchSession;
}

/** Use one TwitchAuthSession per probe; two providers on the same streamers row clobber each other's refresh token. */
export async function resolveSession(): Promise<ProbeSession> {
  const auth = new TwitchAuthSession({
    db,
    streamerId: env.streamerId,
    clientId: env.twitchClientId,
    clientSecret: env.twitchClientSecret,
  });
  try {
    return { auth, session: await auth.ensure() };
  } catch (error) {
    fail("auth session could not be built", error instanceof Error ? error.message : String(error));
  }
}

/** Call only after ensure() has refreshed the token: an expired stored token answers "invalid" and its scopes are never read. */
export async function readGrant(session: TwitchSession): Promise<Grant> {
  const info = await session.apiClient
    .asUser(session.broadcasterUserId, (ctx) => ctx.getTokenInfo())
    .catch((error: unknown) =>
      fail(
        "could not read the token's scopes from Twitch",
        error instanceof Error ? error.message : String(error)
      )
    );
  const scopes = info.scopes ?? [];
  const missing = TWITCH_SCOPES.filter((scope) => !scopes.includes(scope));
  console.log(`token ok: login=${info.userName ?? "?"} scopes=[${scopes.join(", ")}]`);
  return { login: info.userName ?? "?", scopes, missing };
}

/** A missing required scope fails the probe even when the probe's own path still works. */
export function assertGrant(grant: Grant): void {
  if (!grant.missing.length) return;
  fail(`token is missing required scope(s): ${grant.missing.join(", ")}`, CONNECT_FLOW_HINT);
}

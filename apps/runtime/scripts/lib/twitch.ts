/**
 * The Twitch half both probes share.
 *
 * Three things live here because both probes do them: the credential preflight, the session
 * they talk to Twitch through, and the one scope check. The two copies of the last one had
 * already drifted — one failed on a missing scope and the other only warned, and one read the
 * stored token while the other read the refreshed one — so a probe that answers "is this grant
 * the one the platform expects?" could give two different answers to the same grant. One grant,
 * one verdict.
 */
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

/**
 * How to get a missing scope granted — one answer, whichever probe says it.
 *
 * Both halves are needed. Twitch only grants what was asked for at authorize time, and the
 * consent screen only re-shows once the app is disconnected, so "just sign in again" quietly
 * re-authorizes the same scopes and the re-run looks like it did nothing.
 */
export const CONNECT_FLOW_HINT =
  "Re-run the connect flow — Twitch only grants scopes that were asked for at authorize time, " +
  "and the consent screen only re-shows once the app is disconnected " +
  "(https://www.twitch.tv/settings/connections)";

/**
 * The credentials and the streamer row, or nothing.
 *
 * Both probes need the same three things before they touch Twitch: the app credentials, the row
 * for the streamer they are about to talk to, and the tokens on it. A missing one of those is a
 * setup problem rather than a probe result, so it stops the probe here.
 */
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

/**
 * The session a probe talks to Twitch through, resolved and refreshed.
 *
 * One `TwitchAuthSession` per probe, so the chat source and the probe share one
 * `RefreshingAuthProvider` and one rotation of the refresh token — two providers against the
 * same `streamers` row are the clobbering race `TwitchAuthSession`'s own comment is about.
 */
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

/**
 * The grant, asked of Twitch rather than of our own records, because the grant is Twitch's
 * opinion and ours is a cache of it.
 *
 * Read after `ensure()` has refreshed the stored token, so this is the grant on the token the
 * probe will actually use — not the possibly-stale one in the DB row, which is also the one
 * whose expiry hides the scopes altogether: an expired stored token answers "invalid", the
 * scopes are never read, and the drift goes unnoticed exactly when the operator needs it.
 *
 * This is also the only place the scope list in `apps/web`'s connect route is checked against
 * the one the chat source needs — they are two copies in two separately deployed apps, and this
 * is where a drift between them becomes visible.
 */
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

/**
 * The verdict both probes give the same grant.
 *
 * A roadmap scope this grant does not carry is a drift between the two copies of the scope
 * list, and it is a defect even when the probe's own path still works: the goof that needs
 * that scope breaks during a stream, not during a probe. So it fails the probe, in both of
 * them, with the same message — one grant, one answer, one fix.
 *
 * Each probe calls this where its own results are still worth printing: `twitch-probe` has
 * nothing else to report, and `platform-probe` reports which subscriptions Twitch accepted
 * first.
 */
export function assertGrant(grant: Grant): void {
  if (!grant.missing.length) return;
  fail(`token is missing required scope(s): ${grant.missing.join(", ")}`, CONNECT_FLOW_HINT);
}

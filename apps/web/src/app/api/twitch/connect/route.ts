import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { env } from "@/lib/env";

/**
 * Twitch only grants what was asked for here, so this list is what the runtime's chat source
 * is later stuck with. It is duplicated from `TWITCH_SCOPES` in `apps/runtime` because the two
 * apps deploy separately and neither can import the other; `pnpm --filter @goofs/runtime
 * twitch-probe` diffs the granted scopes against that list, which is what catches a drift
 * between these two copies before a stream does.
 */
const SCOPES = ["user:read:chat", "user:write:chat"];

export async function GET() {
  if (!env.twitchClientId) {
    return NextResponse.json(
      { error: "TWITCH_CLIENT_ID not configured — see README's Going Live section" },
      { status: 400 }
    );
  }

  const state = randomUUID();
  const redirectUri = `${env.siteUrl}/api/twitch/callback`;
  const authorizeUrl = new URL("https://id.twitch.tv/oauth2/authorize");
  authorizeUrl.searchParams.set("client_id", env.twitchClientId);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("scope", SCOPES.join(" "));
  authorizeUrl.searchParams.set("state", state);

  const res = NextResponse.redirect(authorizeUrl);
  res.cookies.set("twitch_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  });
  return res;
}

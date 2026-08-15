import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { streamers, encryptToken } from "@goofs/db";
import { env } from "@/lib/env";
import { db } from "@/lib/db";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieState = req.cookies.get("twitch_oauth_state")?.value;

  if (!code || !state || !cookieState || state !== cookieState) {
    return NextResponse.json({ error: "invalid oauth state" }, { status: 400 });
  }

  const redirectUri = `${env.siteUrl}/api/twitch/callback`;
  const tokenRes = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.twitchClientId,
      client_secret: env.twitchClientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    return NextResponse.json(
      { error: `Twitch token exchange failed: ${await tokenRes.text()}` },
      { status: 502 }
    );
  }

  const tokenData = (await tokenRes.json()) as {
    access_token: string;
    refresh_token: string;
  };

  const userRes = await fetch("https://api.twitch.tv/helix/users", {
    headers: {
      authorization: `Bearer ${tokenData.access_token}`,
      "client-id": env.twitchClientId,
    },
  });
  if (!userRes.ok) {
    return NextResponse.json(
      { error: `Twitch user lookup failed: ${await userRes.text()}` },
      { status: 502 }
    );
  }
  const userData = (await userRes.json()) as {
    data: Array<{ id: string; login: string }>;
  };
  const user = userData.data[0];
  if (!user) {
    return NextResponse.json({ error: "no Twitch user returned" }, { status: 502 });
  }

  // MVP is single-tenant (MVP.md) — OAuth updates the one seeded dogfood streamer row rather
  // than creating a new tenant per Twitch login.
  await db
    .update(streamers)
    .set({
      twitchUserId: user.id,
      twitchLogin: user.login,
      twitchAccessTokenEnc: encryptToken(tokenData.access_token),
      twitchRefreshTokenEnc: encryptToken(tokenData.refresh_token),
    })
    .where(eq(streamers.id, env.streamerId));

  // Back to the landing page. Returning to a specific goof's panel becomes possible in M3,
  // when the control panel exists and is keyed by goof instance rather than by streamer.
  const res = NextResponse.redirect(`${env.siteUrl}/`);
  res.cookies.delete("twitch_oauth_state");
  return res;
}

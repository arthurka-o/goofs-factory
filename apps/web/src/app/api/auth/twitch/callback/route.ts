import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { createSession, resolveStreamerForTwitch } from "@/lib/auth";
import { exchangeCode, fetchUser } from "@/lib/twitch";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieState = req.cookies.get("gf_oauth_state")?.value;

  if (!code || !state || !cookieState || state !== cookieState) {
    return NextResponse.json({ error: "invalid oauth state" }, { status: 400 });
  }

  try {
    const tokens = await exchangeCode(code);
    const user = await fetchUser(tokens.accessToken);
    const streamerId = resolveStreamerForTwitch(user, tokens);
    await createSession(streamerId, req.headers.get("user-agent"));
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    );
  }

  const res = NextResponse.redirect(`${env.siteUrl}/`);
  res.cookies.delete("gf_oauth_state");
  return res;
}

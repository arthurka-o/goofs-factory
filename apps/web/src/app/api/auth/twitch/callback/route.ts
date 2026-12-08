import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { createSession, resolveStreamerForTwitch } from "@/lib/auth";
import { exchangeCode, fetchUser } from "@/lib/twitch";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieState = req.cookies.get("gf_oauth_state")?.value;

  // Twitch sends the user back with `error` when they decline, and with nothing at all when
  // they close the window mid-flow.
  if (url.searchParams.get("error")) return redirectTo("/?authError=declined");

  if (!code || !state || !cookieState || state !== cookieState) {
    return redirectTo("/?authError=stale");
  }

  try {
    const tokens = await exchangeCode(code);
    const user = await fetchUser(tokens.accessToken);
    const streamerId = resolveStreamerForTwitch(user, tokens);
    await createSession(streamerId, req.headers.get("user-agent"));
  } catch (err) {
    console.error("[auth] twitch sign-in failed:", err);
    return redirectTo("/?authError=failed");
  }

  const returnTo = req.cookies.get("gf_return_to")?.value;
  const target = returnTo && /^\/(?!\/)/.test(returnTo) ? returnTo : "/?s=make";
  const res = NextResponse.redirect(new URL(target, env.siteUrl));
  res.cookies.delete("gf_oauth_state");
  res.cookies.delete("gf_return_to");
  return res;
}

/** A failure is a page the streamer can read, not a JSON body they have to guess at. */
function redirectTo(path: string) {
  const res = NextResponse.redirect(new URL(path, env.siteUrl));
  res.cookies.delete("gf_oauth_state");
  res.cookies.delete("gf_return_to");
  return res;
}

import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { env } from "@/lib/env";
import { authorizeUrl } from "@/lib/twitch";

/**
 * The `state` value is stored in an httpOnly cookie and verified on the callback.
 * It is the only defense against a login-CSRF.
 */
export async function GET(req: NextRequest) {
  if (!env.twitchClientId) {
    return NextResponse.redirect(new URL("/?authError=not-configured", env.siteUrl));
  }

  const state = randomUUID();
  const res = NextResponse.redirect(authorizeUrl(state));
  res.cookies.set("gf_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 600,
    path: "/",
  });

  // Where to land afterwards. A path on this site and nothing else, or it is an open redirect.
  const returnTo = req.nextUrl.searchParams.get("returnTo");
  if (returnTo && /^\/(?!\/)/.test(returnTo)) {
    res.cookies.set("gf_return_to", returnTo, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 600,
      path: "/",
    });
  }
  return res;
}

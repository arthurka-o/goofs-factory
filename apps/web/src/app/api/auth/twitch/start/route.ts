import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { env } from "@/lib/env";
import { authorizeUrl } from "@/lib/twitch";

/**
 * The `state` value is stored in an httpOnly cookie and verified on the callback.
 * It is the only defense against a login-CSRF.
 */
export async function GET() {
  if (!env.twitchClientId) {
    return NextResponse.json(
      { error: "TWITCH_CLIENT_ID not configured — see .env.example" },
      { status: 400 }
    );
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
  return res;
}

import "server-only";
import { env } from "./env";

/**
 * Twitch OAuth, the sign-in side.
 *
 * The full read roadmap is requested at sign-up (`docs/Platforms.md`), not per goof — re-auth
 * to add a scope later is real friction. This must match `TWITCH_SCOPES` in `@goofs/twitch`
 * (which `apps/runtime` reads); the two apps deploy separately and cannot import each other, so
 * `twitch-probe` diffs the scopes actually granted against the runtime's copy to catch drift.
 *
 * **No write scopes beyond chat.** A goof observes the stream; it does not run it.
 */
export const TWITCH_SCOPES = [
  "user:read:chat",
  "user:write:chat",
  "moderator:read:followers",
  "channel:read:subscriptions",
  "bits:read",
  "channel:read:redemptions",
  "channel:read:predictions",
  "channel:read:polls",
  "channel:read:hype_train",
];

export const TWITCH_REDIRECT_PATH = "/api/auth/twitch/callback";

export function authorizeUrl(state: string): string {
  const url = new URL("https://id.twitch.tv/oauth2/authorize");
  url.searchParams.set("client_id", env.twitchClientId);
  url.searchParams.set("redirect_uri", `${env.siteUrl}${TWITCH_REDIRECT_PATH}`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", TWITCH_SCOPES.join(" "));
  url.searchParams.set("state", state);
  return url.toString();
}

export interface TwitchTokens {
  accessToken: string;
  refreshToken: string;
}

export async function exchangeCode(code: string): Promise<TwitchTokens> {
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.twitchClientId,
      client_secret: env.twitchClientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: `${env.siteUrl}${TWITCH_REDIRECT_PATH}`,
    }),
  });
  if (!res.ok) throw new Error(`Twitch token exchange failed: ${await res.text()}`);
  const data = (await res.json()) as { access_token: string; refresh_token: string };
  return { accessToken: data.access_token, refreshToken: data.refresh_token };
}

export interface TwitchUser {
  id: string;
  login: string;
  displayName: string;
  profileImageUrl: string;
}

export async function fetchUser(accessToken: string): Promise<TwitchUser> {
  const res = await fetch("https://api.twitch.tv/helix/users", {
    headers: {
      authorization: `Bearer ${accessToken}`,
      "client-id": env.twitchClientId,
    },
  });
  if (!res.ok) throw new Error(`Twitch user lookup failed: ${await res.text()}`);
  const data = (await res.json()) as {
    data: Array<{
      id: string;
      login: string;
      display_name: string;
      profile_image_url: string;
    }>;
  };
  const user = data.data[0];
  if (!user) throw new Error("Twitch returned no user");
  return {
    id: user.id,
    login: user.login,
    displayName: user.display_name,
    profileImageUrl: user.profile_image_url,
  };
}

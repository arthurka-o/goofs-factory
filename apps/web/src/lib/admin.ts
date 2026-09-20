import "server-only";
import { redirect } from "next/navigation";
import { getSession } from "./auth";
import { env } from "./env";

/**
 * Closed-beta has one admin: Arthur. The gate is a Twitch login string in env, compared
 * case-insensitively against the signed-in session's `twitchLogin`. Empty env disables the
 * admin pages — useful locally without committing the admin's login to a checked-in file.
 *
 * Replaces `devPagesEnabled` for admin functionality: dev pages stay a separate env-flag
 * (`ENABLE_DEV_PAGES`) because they describe plumbing a streamer should never see, while admin
 * functions are for the one human running the box.
 *
 * Returns the session when the viewer matches; otherwise redirects to the dashboard root with
 * a flash message left as a follow-up (the closed beta has no flash infrastructure yet, so the
 * redirect is silent for now — adding `?denied=admin` here will wire it up once one exists).
 */
export async function requireAdmin(): Promise<NonNullable<Awaited<ReturnType<typeof getSession>>>> {
  const session = await getSession();
  if (!session) redirect("/");

  const admin = env.adminTwitchLogin.trim().toLowerCase();
  const login = session.streamer.twitchLogin?.trim().toLowerCase() ?? "";
  if (!admin || !login || login !== admin) redirect("/");

  return session;
}
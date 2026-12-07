import "server-only";
import { redirect } from "next/navigation";
import { getSession } from "./auth";
import { env } from "./env";

/** An empty admin login env var disables the admin pages for everyone; set it locally instead of committing the admin login. */
export async function requireAdmin(): Promise<NonNullable<Awaited<ReturnType<typeof getSession>>>> {
  const session = await getSession();
  if (!session) redirect("/");

  const admin = env.adminTwitchLogin.trim().toLowerCase();
  const login = session.streamer.twitchLogin?.trim().toLowerCase() ?? "";
  if (!admin || !login || login !== admin) redirect("/");

  return session;
}
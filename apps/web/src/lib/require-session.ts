import "server-only";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { goofInstances, type GoofInstanceRow } from "@goofs/db";
import { db } from "./db";
import { getSession, type Session } from "./auth";

/**
 * The Server-Component half of the session helpers. Kept apart from `./auth` because
 * `next/navigation` pulls in the app-router client context, which the route-handler tests
 * (run under `--conditions=react-server`) cannot load — and those only need `./auth`.
 */

/** For pages that must not render without a login. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect("/");
  return session;
}

/**
 * A session plus the instance it is allowed to touch. `notFound()` rather than a 403 for an
 * instance owned by someone else: whether that id exists is not this streamer's business.
 */
export async function requireInstanceOwnership(
  instanceId: string
): Promise<{ session: Session; instance: GoofInstanceRow }> {
  const session = await requireSession();
  const instance = db
    .select()
    .from(goofInstances)
    .where(eq(goofInstances.id, instanceId))
    .get();
  if (!instance || instance.streamerId !== session.streamerId) notFound();
  return { session, instance };
}

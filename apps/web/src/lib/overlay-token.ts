import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { goofInstances, type GoofInstanceRow } from "@goofs/db";
import { db } from "./db";
import { apiError } from "./guards";

/**
 * The overlay's token gate, and the two ways it refuses.
 *
 * The check is one check: the instance id must exist and its overlay token must be the one in
 * the URL. The refusal is two, and that difference is deliberate rather than an accident — a
 * browser asking for the overlay page gets Next's not-found page, while the two overlay routes
 * answer JSON, because the overlay's own client reads a body and a browser wants a page.
 *
 * 404 rather than 403 on a bad token, in both: no reason to confirm the instance exists.
 */

/** The instance, when this token opens it, and null when it does not. */
export function overlayInstance(instanceId: string, token: string): GoofInstanceRow | null {
  const [instance] = db
    .select()
    .from(goofInstances)
    .where(eq(goofInstances.id, instanceId))
    .limit(1)
    .all();

  if (!instance || instance.overlayToken !== token) return null;
  return instance;
}

/** The overlay routes' refusal — the same body the panel's routes use. */
export function overlayNotFound(): NextResponse {
  return apiError(404, "Not found");
}

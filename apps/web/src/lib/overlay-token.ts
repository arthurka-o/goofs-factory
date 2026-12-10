import { NextResponse } from "next/server";
import { instanceById, type GoofInstanceRow } from "@goofs/db";
import { db } from "./db";
import { apiError } from "./guards";

/** Bad overlay tokens return 404 rather than 403, so a bad token never confirms that the instance id exists. */
export function overlayInstance(instanceId: string, token: string): GoofInstanceRow | null {
  const instance = instanceById(db, instanceId);

  if (!instance || instance.overlayToken !== token) return null;
  return instance;
}

/** The overlay routes' refusal — the same body the panel's routes use. */
export function overlayNotFound(): NextResponse {
  return apiError(404, "Not found");
}

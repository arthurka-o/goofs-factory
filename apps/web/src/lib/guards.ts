import { NextResponse } from "next/server";
import { instanceGuardFromRequest, SIGN_IN_REQUIRED } from "./auth";
import { RuntimeApiError } from "./runtime";

/**
 * The gates the routes under `app/api` run before they do anything, and the one shape they all
 * refuse in.
 *
 * The body is always `{ ok: false, error }` — the panel reads that, and so does the overlay —
 * but the *status* is not the same everywhere, and the difference is deliberate:
 *
 *  - 401 "Sign in first." — the request carries no signed-in session.
 *  - 404 "No such goof" — a signed-in streamer asking for an instance that is not theirs. A 404
 *    rather than a 403: whether an instance id exists is not another streamer's business.
 *  - the runtime's own status, or 500 — something downstream failed.
 *
 * These were written out by hand in thirteen routes, and a route that drifted from the others
 * would change a status code or a body that only the panel and the overlay ever read.
 */

/** The refusal body, with the status the gate decided. */
export function apiError(status: number, error: string): NextResponse {
  return NextResponse.json({ ok: false, error }, { status });
}

/** The refusal when the request carries no signed-in session. */
export function unauthorized(): NextResponse {
  return apiError(401, SIGN_IN_REQUIRED);
}

/**
 * The ownership gate: the answer to send when this browser does not own the instance, or null
 * when it does. The session behind it is not handed back — these routes need to know the press
 * is allowed, and nothing else.
 */
export function instanceGate(req: Request, instanceId: string): NextResponse | null {
  const result = instanceGuardFromRequest(req, instanceId);
  return "status" in result ? apiError(result.status, result.error) : null;
}

/** A runtime failure, in the shape the panel reads. */
export function runtimeFailure(err: unknown): NextResponse {
  const status = err instanceof RuntimeApiError ? err.status : 500;
  return apiError(status, err instanceof Error ? err.message : String(err));
}

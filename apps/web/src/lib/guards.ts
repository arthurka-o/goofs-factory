import { NextResponse } from "next/server";
import { instanceGuardFromRequest, SIGN_IN_REQUIRED } from "./auth";
import { RuntimeApiError } from "./runtime";

/** Ownership failures must return 404, not 403: whether an instance id exists is not another streamer's business. */
export function apiError(status: number, error: string): NextResponse {
  return NextResponse.json({ ok: false, error }, { status });
}

/** The refusal when the request carries no signed-in session. */
export function unauthorized(): NextResponse {
  return apiError(401, SIGN_IN_REQUIRED);
}

export function instanceGate(req: Request, instanceId: string): NextResponse | null {
  const result = instanceGuardFromRequest(req, instanceId);
  return "status" in result ? apiError(result.status, result.error) : null;
}

/** A runtime failure, in the shape the panel reads. */
export function runtimeFailure(err: unknown): NextResponse {
  const status = err instanceof RuntimeApiError ? err.status : 500;
  return apiError(status, err instanceof Error ? err.message : String(err));
}

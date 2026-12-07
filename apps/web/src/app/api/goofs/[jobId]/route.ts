import { NextResponse } from "next/server";
import { cancelRun, fetchRun } from "@/lib/runtime";
import { sessionFromRequest } from "@/lib/auth";
import { runtimeFailure, unauthorized } from "@/lib/guards";

/** A 404 means no such job, not yours, or a runtime restart (jobs live in memory) — the screen treats all three as "start again". */
export async function GET(req: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const session = sessionFromRequest(req);
  if (!session) return unauthorized();

  const { jobId } = await params;

  try {
    return NextResponse.json({ ok: true, ...(await fetchRun(session.streamerId, jobId)) });
  } catch (err) {
    return runtimeFailure(err);
  }
}

/** Ownership comes from the session, never the request body; the runtime's cancel re-checks it. */
export async function DELETE(req: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const session = sessionFromRequest(req);
  if (!session) return unauthorized();

  const { jobId } = await params;

  const { status } = await cancelRun(session.streamerId, jobId);
  return NextResponse.json({ ok: status === 200, status }, { status });
}

import { NextResponse } from "next/server";
import { cancelGeneration, fetchGenerationJob, RuntimeApiError } from "@/lib/runtime";
import { sessionFromRequest } from "@/lib/auth";

/**
 * Polled by the create screen while a generation runs.
 *
 * The streamer id is taken from the session and handed to the runtime, which resolves the job
 * through it — a request body could lie about ownership, and this route carries nothing a
 * browser could set. A 404 here is not only "no such job" or "not yours": jobs live in the
 * runtime's memory, so a restart — which `tsx watch` does on any runtime edit — looks
 * identical. The screen treats all three as "start again" rather than as an error, because
 * there is nothing to recover in any of those cases.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }
  const { jobId } = await params;

  try {
    return NextResponse.json({
      ok: true,
      ...(await fetchGenerationJob(session.streamerId, jobId)),
    });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

/**
 * Stop a running generation. The streamer id is taken from the session — a request body
 * could lie about ownership, and the runtime's `cancel` re-checks, so this is the only
 * field worth pulling from the cookie.
 *
 * Status mapping mirrors the runtime: 200 (cancelled), 404 (gone / not yours), 409 (already
 * finished — the screen stops polling either way and lets the next refresh show the result).
 */
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }
  const { jobId } = await params;

  const { status } = await cancelGeneration(session.streamerId, jobId);
  return NextResponse.json({ ok: status === 200, status }, { status });
}


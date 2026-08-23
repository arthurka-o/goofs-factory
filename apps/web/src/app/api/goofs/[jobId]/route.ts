import { NextResponse } from "next/server";
import { fetchGenerationJob, RuntimeApiError } from "@/lib/runtime";

/**
 * Polled by the create screen while a generation runs.
 *
 * A 404 here is not only "no such job": jobs live in the runtime's memory, so a restart —
 * which `tsx watch` does on any runtime edit — looks identical. The screen treats both as
 * "start again" rather than as an error, because there is nothing to recover either way.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const { jobId } = await params;

  try {
    return NextResponse.json({ ok: true, job: await fetchGenerationJob(jobId) });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

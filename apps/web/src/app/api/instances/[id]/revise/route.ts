import { NextResponse, type NextRequest } from "next/server";
import { RuntimeApiError, startRevision } from "@/lib/runtime";
import { instanceGuardFromRequest } from "@/lib/auth";

/**
 * Step 13: the streamer's feedback on a running goof. Answers with the job to poll (the same
 * `/api/goofs/[jobId]` polling route generation uses). The runtime stores a new version and
 * does **not** repin — the streamer promotes from the Versions panel.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const guard = instanceGuardFromRequest(req, id);
  if ("status" in guard) {
    return NextResponse.json({ ok: false, error: guard.error }, { status: guard.status });
  }

  const body = (await req.json()) as { feedback?: unknown };
  const feedback = typeof body.feedback === "string" ? body.feedback.trim() : "";
  if (!feedback) {
    return NextResponse.json({ ok: false, error: "Say what you want changed." }, { status: 400 });
  }

  try {
    const job = await startRevision(id, feedback);
    return NextResponse.json({ ok: true, job });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

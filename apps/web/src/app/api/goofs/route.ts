import { NextResponse, type NextRequest } from "next/server";
import { RuntimeApiError, startGeneration } from "@/lib/runtime";

/**
 * Starts a generation. The browser never reaches the runtime directly, so this is where the
 * internal token gets attached — same shape as every other privileged route here.
 *
 * It answers as soon as the job exists rather than when the goof does. The runtime's 409s
 * come through unchanged and both mean "not now" rather than "broken": no vendor is
 * configured, or this streamer already has a generation running.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json()) as { description?: unknown; override?: unknown };
  const description = typeof body.description === "string" ? body.description.trim() : "";

  if (!description) {
    return NextResponse.json(
      { ok: false, error: "Describe the goof you want." },
      { status: 400 }
    );
  }

  try {
    const job = await startGeneration(description, body.override === true);
    return NextResponse.json({ ok: true, job });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

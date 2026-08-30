import { NextResponse, type NextRequest } from "next/server";
import { dispatchControl, RuntimeApiError } from "@/lib/runtime";
import { instanceGuardFromRequest } from "@/lib/auth";

/**
 * Goof control dispatch. The body is `{ controlId, value }` and is never validated against
 * an enumerated list — the platform does not know what controls a goof has published, and
 * `board:7` has to work without anyone having declared it ahead of time.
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

  const body = (await req.json()) as { controlId?: string; value?: unknown };

  if (typeof body.controlId !== "string") {
    return NextResponse.json({ ok: false, error: "controlId is required" }, { status: 400 });
  }

  try {
    const result = await dispatchControl(
      id,
      body.controlId,
      (body.value ?? null) as never
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

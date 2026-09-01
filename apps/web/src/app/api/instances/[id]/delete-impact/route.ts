import { NextResponse, type NextRequest } from "next/server";
import { fetchDeleteImpact, RuntimeApiError } from "@/lib/runtime";
import { instanceGuardFromRequest } from "@/lib/auth";

/** What deleting this installed goof would destroy — the confirm dialog reads its wording from here. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const guard = instanceGuardFromRequest(req, id);
  if ("status" in guard) {
    return NextResponse.json({ ok: false, error: guard.error }, { status: guard.status });
  }
  try {
    return NextResponse.json({ ok: true, impact: await fetchDeleteImpact(id) });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

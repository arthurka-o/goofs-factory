import { NextResponse, type NextRequest } from "next/server";
import { fetchVersions, RuntimeApiError } from "@/lib/runtime";
import { instanceGuardFromRequest } from "@/lib/auth";

/** A goof's version history — rollback targets, changelogs, and state-compat with what runs now. */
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
    return NextResponse.json({ ok: true, ...(await fetchVersions(id)) });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { deleteInstance, RuntimeApiError } from "@/lib/runtime";
import { instanceGuardFromRequest } from "@/lib/auth";

/**
 * Delete a streamer's installed goof. The runtime stops it, drops the instance and its live
 * state, and — for a private definition with no instance left — the definition and every
 * version too. A library definition is shared and stays; the same goof re-installs from the
 * library. The client is expected to have confirmed against `GET .../delete-impact` first.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const guard = instanceGuardFromRequest(req, id);
  if ("status" in guard) {
    return NextResponse.json({ ok: false, error: guard.error }, { status: guard.status });
  }
  try {
    const result = await deleteInstance(id);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

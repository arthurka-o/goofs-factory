import { NextResponse } from "next/server";
import { fetchSnapshot, RuntimeApiError } from "@/lib/runtime";

/**
 * Re-fetched by the control panel once its WebSocket is open. The server component already
 * supplies a snapshot for first paint; this closes the window between that render and the
 * socket being ready, so nothing that changed in between is missed.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    return NextResponse.json({ ok: true, snapshot: await fetchSnapshot(id) });
  } catch (err) {
    const status = err instanceof RuntimeApiError ? err.status : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status }
    );
  }
}

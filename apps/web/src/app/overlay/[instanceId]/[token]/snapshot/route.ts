import { NextResponse } from "next/server";
import { fetchSnapshot } from "@/lib/runtime";
import { overlayInstance, overlayNotFound } from "@/lib/overlay-token";

/**
 * The overlay's re-sync, gated by the same overlay token as the page. Fetched once the
 * socket is open, closing the window between server render and subscription — an overlay is
 * a view of state and can never be the thing that owns it.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ instanceId: string; token: string }> }
) {
  const { instanceId, token } = await params;

  if (!overlayInstance(instanceId, token)) return overlayNotFound();

  try {
    return NextResponse.json({ ok: true, snapshot: await fetchSnapshot(instanceId) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    );
  }
}

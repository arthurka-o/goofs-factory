import { NextResponse } from "next/server";
import { fetchSnapshot } from "@/lib/runtime";
import { overlayInstance, overlayNotFound } from "@/lib/overlay-token";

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

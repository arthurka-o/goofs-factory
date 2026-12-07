import { NextResponse } from "next/server";
import { fetchViewChunk } from "@/lib/runtime";
import { overlayInstance, overlayNotFound } from "@/lib/overlay-token";

/** The path segment is the content hash of the chunk: the URL must change exactly when the code does, so a long max-age can never serve stale overlay JS. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ instanceId: string; token: string; hash: string }> }
) {
  const { instanceId, token, hash } = await params;

  if (!overlayInstance(instanceId, token)) return overlayNotFound();

  const upstream = await fetchViewChunk(instanceId, hash);
  if (!upstream.ok) {
    return NextResponse.json({ ok: false, error: "No view chunk" }, { status: 404 });
  }

  return new NextResponse(await upstream.text(), {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}

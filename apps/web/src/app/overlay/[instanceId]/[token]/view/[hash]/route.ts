import { NextResponse } from "next/server";
import { fetchViewChunk } from "@/lib/runtime";
import { overlayInstance, overlayNotFound } from "@/lib/overlay-token";

/**
 * The compiled view chunk, proxied through the Next app rather than fetched cross-origin
 * from the runtime — that keeps the token gate in one place and avoids CORS on a module
 * import.
 *
 * The bundle hash is in the path, so the URL changes exactly when the code does. OBS Browser
 * Sources cache aggressively, and stale overlay JS is a classic way to lose an hour
 * debugging something already fixed; content addressing makes that structurally impossible
 * and lets the response carry a long max-age instead of fighting the cache.
 */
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

import { NextResponse } from "next/server";
import { basename } from "node:path";
import { sessionFromRequest } from "@/lib/auth";
import { deleteAsset, readAssetFile } from "@/lib/assets";

/**
 * Serving is unauthenticated on purpose: an overlay in OBS carries no session, and the URL
 * already contains an unguessable UUID. Deleting is not — it names a row and mutates the
 * library, so it needs the owning session.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ file: string }> }
) {
  const { file } = await params;
  const found = await readAssetFile(basename(file));
  if (!found) {
    return NextResponse.json({ ok: false, error: "No such asset" }, { status: 404 });
  }
  return new NextResponse(new Uint8Array(found.bytes), {
    headers: {
      "content-type": found.contentType,
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ file: string }> }
) {
  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }
  const { file } = await params;
  // The segment may be a bare id or `<id><ext>`; the row is keyed by id.
  const id = basename(file).replace(/\.[a-z0-9]+$/i, "");
  const removed = await deleteAsset(session.streamerId, id);
  if (!removed) {
    return NextResponse.json({ ok: false, error: "No such asset" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

export const runtime = "nodejs";

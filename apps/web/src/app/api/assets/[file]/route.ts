import { NextResponse } from "next/server";
import { basename } from "node:path";
import { sessionFromRequest } from "@/lib/auth";
import { deleteAsset, normalizeAssetName, readAssetFile, renameAsset } from "@/lib/assets";

/**
 * Serving is unauthenticated on purpose: an overlay in OBS carries no session, and the URL
 * already contains an unguessable UUID. Renaming and deleting are not — they name a row and
 * mutate the library, so they need the owning session.
 */

/** The segment may be a bare id or `<id><ext>`; the row is keyed by id. */
function idFromSegment(file: string): string {
  return basename(file).replace(/\.[a-z0-9]+$/i, "");
}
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

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ file: string }> }
) {
  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const name = normalizeAssetName(typeof body?.name === "string" ? body.name : "");
  if (!name) {
    return NextResponse.json({ ok: false, error: "Name can't be empty" }, { status: 400 });
  }

  const { file } = await params;
  const asset = renameAsset(session.streamerId, idFromSegment(file), name);
  if (!asset) {
    return NextResponse.json({ ok: false, error: "No such asset" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, asset });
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
  const removed = await deleteAsset(session.streamerId, idFromSegment(file));
  if (!removed) {
    return NextResponse.json({ ok: false, error: "No such asset" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

export const runtime = "nodejs";

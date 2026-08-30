import { NextResponse } from "next/server";
import { sessionFromRequest } from "@/lib/auth";
import { listAssets, storeUpload, type AssetKind } from "@/lib/assets";

/**
 * The streamer's asset library. `GET ?kind=audio` backs the picker on an audio control; `POST`
 * adds a file. What a control stores is the returned `url`, never the id — see `@/lib/assets`.
 */
export async function GET(req: Request) {
  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }

  const kindParam = new URL(req.url).searchParams.get("kind");
  const kind =
    kindParam === "image" || kindParam === "audio" ? (kindParam as AssetKind) : undefined;

  return NextResponse.json({ ok: true, assets: listAssets(session.streamerId, kind) });
}

export async function POST(req: Request) {
  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: "No file uploaded" }, { status: 400 });
  }

  const result = await storeUpload(session.streamerId, file);
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true, asset: result.asset });
}

export const runtime = "nodejs";

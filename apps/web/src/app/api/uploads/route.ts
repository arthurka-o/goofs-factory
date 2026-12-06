import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { env } from "@/lib/env";
import { sessionFromRequest } from "@/lib/auth";
import { IMAGE_EXT_BY_TYPE } from "@/lib/asset-mime";
import { unauthorized } from "@/lib/guards";

/**
 * Legacy `/api/uploads` — kept for the overlay's old image controls that still point here. The
 * per-streamer store (`/api/assets`) does its own env-driven quota and is the one the dashboard
 * surfaces; this route is a thinner write path that exists because some overlays were deployed
 * before the library existed. Per-file cap only; a streamer who hits `MAX_BYTES` is pointed at
 * `/api/assets` by the dashboard's rename flow.
 *
 * It takes images only, and that is a narrowing of the library's own table rather than a
 * second one: an overlay image control takes a picture, not a sound.
 */

const MAX_BYTES = 8 * 1024 * 1024;

/** Backs the `image` control kind: the stored value is the URL this returns. */
export async function POST(req: NextRequest) {
  if (!sessionFromRequest(req)) return unauthorized();

  const form = await req.formData();
  const file = form.get("file");

  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: "No file uploaded" }, { status: 400 });
  }

  const extension = IMAGE_EXT_BY_TYPE.get(file.type);
  if (!extension) {
    return NextResponse.json(
      { ok: false, error: `Unsupported image type: ${file.type || "unknown"}` },
      { status: 415 }
    );
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: "Image is over 8MB" }, { status: 413 });
  }

  const dir = env.uploadsDir;
  await mkdir(dir, { recursive: true });

  // Random name with a whitelisted extension — the uploaded filename never reaches disk.
  const name = `${randomUUID()}${extension}`;
  await writeFile(join(dir, name), Buffer.from(await file.arrayBuffer()));

  return NextResponse.json({ ok: true, url: `/api/uploads/${name}` });
}

export const runtime = "nodejs";

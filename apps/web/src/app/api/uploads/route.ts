import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { env } from "@/lib/env";
import { sessionFromRequest } from "@/lib/auth";

/** Only what an overlay can actually render, and nothing that could execute. */
const ALLOWED = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/gif", ".gif"],
  ["image/webp", ".webp"],
]);

const MAX_BYTES = 8 * 1024 * 1024;

/**
 * Legacy `/api/uploads` — kept for the overlay's old image controls that still point here. The
 * per-streamer store (`/api/assets`) does its own env-driven quota and is the one the dashboard
 * surfaces; this route is a thinner write path that exists because some overlays were deployed
 * before the library existed. Per-file cap only; a streamer who hits `MAX_BYTES` is pointed at
 * `/api/assets` by the dashboard's rename flow.
 */

/** Backs the `image` control kind: the stored value is the URL this returns. */
export async function POST(req: NextRequest) {
  if (!sessionFromRequest(req)) {
    return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });
  }

  const form = await req.formData();
  const file = form.get("file");

  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: "No file uploaded" }, { status: 400 });
  }

  const extension = ALLOWED.get(file.type);
  if (!extension) {
    return NextResponse.json(
      { ok: false, error: `Unsupported image type: ${file.type || "unknown"}` },
      { status: 415 }
    );
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: "Image is over 8MB" }, { status: 413 });
  }

  const dir = resolve(process.cwd(), env.uploadsDir);
  await mkdir(dir, { recursive: true });

  // Random name with a whitelisted extension — the uploaded filename never reaches disk.
  const name = `${randomUUID()}${extension}`;
  await writeFile(resolve(dir, name), Buffer.from(await file.arrayBuffer()));

  return NextResponse.json({ ok: true, url: `/api/uploads/${name}` });
}

export const runtime = "nodejs";
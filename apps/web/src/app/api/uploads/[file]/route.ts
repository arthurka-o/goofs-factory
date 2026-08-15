import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { env } from "@/lib/env";

const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ file: string }> }
) {
  const { file } = await params;
  // basename() before touching the filesystem: the path segment is attacker-shaped input.
  const name = basename(file);
  const contentType = CONTENT_TYPES[extname(name).toLowerCase()];
  if (!contentType) {
    return NextResponse.json({ ok: false, error: "Not an image" }, { status: 404 });
  }

  try {
    const bytes = await readFile(resolve(process.cwd(), env.uploadsDir, name));
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "content-type": contentType,
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return NextResponse.json({ ok: false, error: "No such image" }, { status: 404 });
  }
}

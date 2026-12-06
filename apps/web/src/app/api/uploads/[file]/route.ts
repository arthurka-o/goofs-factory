import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { env } from "@/lib/env";
import { IMAGE_TYPE_BY_EXT } from "@/lib/asset-mime";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ file: string }> }
) {
  const { file } = await params;
  // basename() before touching the filesystem: the path segment is attacker-shaped input.
  const name = basename(file);
  const contentType = IMAGE_TYPE_BY_EXT.get(extname(name).toLowerCase());
  if (!contentType) {
    return NextResponse.json({ ok: false, error: "Not an image" }, { status: 404 });
  }

  try {
    const bytes = await readFile(join(env.uploadsDir, name));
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

import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { env } from "@/lib/env";

/** Only what an overlay can actually render, and nothing that could execute. */
const ALLOWED = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/gif", ".gif"],
  ["image/webp", ".webp"],
]);

const MAX_BYTES = 8 * 1024 * 1024;

/**
 * Total ceiling across the whole uploads directory.
 *
 * This endpoint is deliberately unauthenticated — one seeded streamer with no session layer is
 * an MVP decision, not an oversight — so the per-file cap alone leaves "anyone who can reach
 * the box fills the disk". The ceiling does not close that; it bounds the damage to a fixed
 * 500MB, which is the proportionate fix until there is an auth layer to hang this off.
 */
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;

async function directorySize(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    total += (await stat(join(dir, entry.name))).size;
  }
  return total;
}

/** Backs the `image` control kind: the stored value is the URL this returns. */
export async function POST(req: NextRequest) {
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

  if ((await directorySize(dir)) + file.size > MAX_TOTAL_BYTES) {
    return NextResponse.json(
      { ok: false, error: "Upload storage is full — remove some images first" },
      { status: 507 }
    );
  }

  // Random name with a whitelisted extension — the uploaded filename never reaches disk.
  const name = `${randomUUID()}${extension}`;
  await writeFile(resolve(dir, name), Buffer.from(await file.arrayBuffer()));

  return NextResponse.json({ ok: true, url: `/api/uploads/${name}` });
}

export const runtime = "nodejs";
